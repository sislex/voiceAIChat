import { DEFAULT_BLOCK_ORDER, type StudioCartDecision, type StudioCartRequest,
  type StudioCartStage, type StudioCartTarget } from '@voicechat/shared'
import { modelDecision, recheckDispatch } from '../prompt/dispatchRanking.js'
import { itemId, type Catalog } from './items.js'

export const questions = {
  target: 'Положить товар в корзину магазина, проверить добавление в превью или изменить код проекта?',
  product: 'Какой товар добавить в корзину?',
  project: 'Какой проект изменить?'
}
export function clarify(missing: keyof typeof questions): StudioCartDecision {
  return { status: 'clarify', missing, question: questions[missing], stages: [] }
}

export function rankCart(set: import('@voicechat/shared').ModeCapabilities, surface: StudioCartStage['surface'],
  action: StudioCartStage['action'], query = '', preferred?: string) {
  // Rank within a surface. Tool metadata is advisory and never grants execution.
  const verb = { inspect: 'inspect quantity количество', editCode: 'edit code изменить код',
    addOne: 'add добавить', verifyQuantity: 'verify quantity проверить количество' }[action]
  const request = query + ' ' + verb + ' cart корзину ' + ({ project: 'project проект', preview: 'preview превью', store: 'store магазин' })[surface]
  const ranking = modelDecision(set, request, {})
  // A shared noun such as "cart" is insufficient to select an action for this stage.
  const verbs = new Set(verb.split(' '))
  const excludedScenarioIds = ranking.candidates.filter(c =>
    (preferred !== undefined && c.id !== preferred) || !c.matchedKeywords.some(word => verbs.has(word))
    || (surface === 'project' ? !c.changesCode : surface === 'store' && c.previewOnly)
  ).map(c => c.id)
  const decision = recheckDispatch(ranking, { excludedScenarioIds,
    constraints: { previewOnly: surface === 'preview', noCodeChanges: surface !== 'project' } })
  const scenario = set.scenarios.find(s => s.id === decision.selected?.id)
  return scenario
}

function stageItems(input: StudioCartRequest, catalog: Catalog, surface: StudioCartStage['surface'],
  action: StudioCartStage['action']) {
  const mode = input.mode ?? 'workspace'
  const source = catalog.modeSources.get(mode)
  const blocks = new Set(['rules', 'instructions', 'currentMessage', 'environment'])
  if (input.task) blocks.add('task')
  if (input.dialogue) blocks.add('history')
  if (surface === 'project' || input.projectId && surface === 'preview') blocks.add('project')
  const ids = (source?.mode.blockOrder ?? DEFAULT_BLOCK_ORDER)
    .filter(key => blocks.has(key) && !source?.mode.disabled.includes(key))
    .map(key => itemId('contextBlock', key))
  ids.push(itemId('mode', source ? 'shared' : 'builtin', mode))
  const set = source?.set
  if (!set) return ids
  const key = (kind: string, id: string) => itemId(kind, 'mode', mode, id)
  for (const rule of set.instructions) if (rule.required) ids.push(key('instruction', rule.id))
  const scenario = rankCart(set, surface, action)
  if (scenario) {
    ids.push(key('scenario', scenario.id))
    for (const skill of scenario.skills) {
      const id = key('skill', skill)
      if (catalog.item(id)) ids.push(id)
    }
  }
  return ids
}

export function planCart(input: StudioCartRequest, catalog: Catalog): StudioCartDecision {
  const { goal, task, dialogue, page, selection, projectId } = input
  const evidence = [goal, task, dialogue]
  const targets = evidence.map(e => e?.target).filter((t): t is StudioCartTarget => !!t)
  const active = page === 'make' ? undefined : page
  const target = targets[0] ?? active ?? selection?.surface
  if (!target || targets.some(t => t !== target) || (target === 'edit' && goal?.target !== 'edit')
    || (target !== 'edit' && ((active && active !== target) || (selection?.surface && selection.surface !== target)))) {
    return clarify('target')
  }
  const products = [...evidence, selection].map(e => e?.productId).filter(Boolean)
  const productId = products[0]
  if (!productId || products.some(id => id !== productId)) return clarify('product')
  if (target === 'edit' && !projectId) return clarify('project')
  const stages: StudioCartStage[] = []
  function stage(action: StudioCartStage['action'], surface: StudioCartStage['surface']) {
    stages.push({ action, surface, itemIds: stageItems(input, catalog, surface, action) })
  }
  if (target === 'edit') stage('editCode', 'project')
  const surface = target === 'store' ? 'store' : 'preview'
  stage('inspect', surface)
  stage('addOne', surface)
  stage('verifyQuantity', surface)
  return { status: 'planned', target, productId, expectedDelta: 1, stages,
    ...(target !== 'store' && projectId ? { projectId } : {}) }
}
