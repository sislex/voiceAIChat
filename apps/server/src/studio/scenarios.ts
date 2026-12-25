import type { ModeScenario, ScenarioExample, ScenarioLibrary, ScenarioRun, StudioCartState, StudioCartStep } from '@voicechat/shared'

export const cartId = 'scenario:builtin:cart'
export const reviewId = 'scenario:builtin:review'

// Examples describe intent only and never grant tool access.
export const cartExamples: import('@voicechat/shared').StudioItemExample[] = [
  {
    phrase: 'Добавь товар в корзину', goal: 'Add a selected product', environment: 'store', object: 'Customer cart',
    allowedActions: ['add', 'verify quantity'], tools: ['store UI'], contraindications: ['checkout', 'payment'],
    requiredInputs: ['product', 'quantity'], expectedResult: 'Quantity increases without placing an order.'
  },
  {
    phrase: 'Добавь товар в корзину', goal: 'Test cart persistence', environment: 'preview', object: 'Isolated cart',
    allowedActions: ['add', 'reload', 'verify total'], tools: ['preview browser'], contraindications: ['live store'],
    requiredInputs: ['preview URL', 'test product'], expectedResult: 'The test item and total survive reload.'
  },
  {
    phrase: 'Добавь товар в корзину', goal: 'Implement add to cart', environment: 'development', object: 'Cart code',
    allowedActions: ['edit', 'test'], tools: ['editor', 'test runner'], contraindications: ['deployment', 'customer data'],
    requiredInputs: ['repository', 'acceptance criteria'], expectedResult: 'The add operation passes a regression test.'
  }
]

// Prices and expectations are fixed by the fixture, never parsed from assistant text.
export const cartSteps: StudioCartStep[] = [
  { action: 'add', product: 'book', unitCents: 1250, expected: { quantities: { book: 1 }, totalCents: 1250 } },
  { action: 'quantity', product: 'book', quantity: 2, expected: { quantities: { book: 2 }, totalCents: 2500 } },
  { action: 'add', product: 'pen', unitCents: 175, expected: { quantities: { book: 2, pen: 1 }, totalCents: 2675 } },
  { action: 'reload', expected: { quantities: { book: 2, pen: 1 }, totalCents: 2675 } },
  { action: 'remove', product: 'book', expected: { quantities: { pen: 1 }, totalCents: 175 } },
  { action: 'clear', expected: { quantities: {}, totalCents: 0 } },
  { action: 'reload', expected: { quantities: {}, totalCents: 0 } }
]

export function checkCart(observations: StudioCartState[]) {
  const results = cartSteps.map(({ action, expected }, index) => {
    const actual = observations[index]
    const issues: string[] = []
    if (!actual) issues.push('missing_state')
    else {
      if (Object.keys(actual.quantities).length !== Object.keys(expected.quantities).length ||
          Object.entries(expected.quantities).some(([key, count]) => actual.quantities[key] !== count)) issues.push('quantities')
      if (actual.totalCents !== expected.totalCents) issues.push('totalCents')
    }
    return { kind: action, passed: !issues.length, detail: issues.join(', ') }
  })
  return { observations, results, passed: observations.length === results.length && results.every(r => r.passed) }
}

export const templates: Record<string, ModeScenario> = {
  [reviewId]: {
    id: 'review', title: 'Code review', when: 'Review the change from return price * count to return price + count.',
    steps: ['Identify the defect', 'Give a counterexample and propose a fix'],
    done: 'Include the expected total 2500 for price 1250 and count 2.',
    inputs: [], skills: [], tools: [], models: []
  },
  [cartId]: {
    id: 'cart', title: 'Shopping cart', when: 'Test cart quantities, totals and persistence in an isolated session.',
    steps: cartSteps.map(step => [step.action, step.product, step.quantity].filter(Boolean).join(' ')),
    done: 'Each line and total must match after every action, including reload.',
    inputs: [], skills: [], tools: [], models: []
  }
}

export interface SavedScenario {
  favorite: boolean
  examples: ScenarioExample[]
  runs: ScenarioRun[]
}

export function library(id: string, scenario: ModeScenario, revision: string, saved: SavedScenario): ScenarioLibrary {
  const original: ScenarioExample = {
    id: 'original-' + revision, source: 'original', revision,
    input: [scenario.when || scenario.title, ...scenario.inputs.map(i => i.name + ': ' + i.description)].join('\n'),
    expected: scenario.done,
    checks: id === reviewId ? [{ kind: 'contains', values: ['2500'] }] : []
  }
  return { examples: [original, ...saved.examples], runs: saved.runs, cart: id === cartId ? cartSteps : undefined }
}
