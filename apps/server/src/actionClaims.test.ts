import { expect, it } from 'vitest'
import { checkActionClaims, type ClaimTool } from './actionClaims.js'

const write: ClaimTool = {
  toolName: 'mcp__make__make_write_file', stageId: 'tool-2',
  status: 'completed', errorReason: null, args: '{"path":"src/cart.ts"}'
}

it('requires a completed matching action for each claim', () => {
  expect(checkActionClaims('Добавил', []).claimCheck).toBe('unconfirmed')
  expect(checkActionClaims('Добавил', [{ ...write, status: 'error', errorReason: 'tool_error' }]).claimCheck).toBe('failed')
  expect(checkActionClaims('Добавил art.ts', [write]).claimCheck).toBe('unconfirmed')
  expect(checkActionClaims('Файл wrong.ts обновил', [write]).claimCheck).toBe('unconfirmed')
  expect(checkActionClaims('Added cart.ts', [{ ...write, args: '{"path":"other.ts","content":"cart.ts"}' }]).claimCheck).toBe('unconfirmed')
  expect(checkActionClaims('Добавил cart.ts', [write])).toMatchObject({
    claimCheck: 'confirmed', claims: [{ actionClass: 'create', verdict: 'confirmed', matchedObject: true, stageId: 'tool-2' }]
  })
  expect(checkActionClaims('Добавил cart.ts', [{ ...write, args: undefined }]).claimCheck).toBe('unconfirmed')
  expect(checkActionClaims('Добавил', [{ ...write, incomplete: true }]).claimCheck).toBe('unconfirmed')
})

it.each(['Могу добавить', 'Сейчас добавлю', 'Нужно добавить', 'Я не добавил', 'I have not updated it',
  'I can create a file', 'Обычный ответ без действий'])('ignores %s', answer => {
  expect(checkActionClaims(answer, [write])).toEqual({ claimCheck: 'none', claims: [] })
})

it('matches normalized tool names and whole identifiers', () => {
  const update = { ...write, toolName: 'tracker:updateIssue', args: '{"id":"SCU-91"}' }
  expect(checkActionClaims('I fixed SCU-91', [update]).claimCheck).toBe('confirmed')
  expect(checkActionClaims('I fixed SCU-9', [update]).claimCheck).toBe('unconfirmed')
  expect(checkActionClaims('Created cart.ts', [{ ...write, toolName: 'Bash', args: 'ls cart.ts' }]).claimCheck).toBe('unconfirmed')
  expect(checkActionClaims('Запустил тесты', [{ ...write, toolName: 'Bash', args: 'npm test' }]).claimCheck).toBe('confirmed')
})

it('preserves failures in a mixed response', () => {
  const send: ClaimTool = { ...write, toolName: 'mcp__mail__send_message', status: 'error', errorReason: 'missing_result' }
  const answer = 'Создала cart.ts и отправила письмо. Выпустила релиз.'
  expect(checkActionClaims(answer, [write]).claimCheck).toBe('unconfirmed')
  expect(checkActionClaims(answer, [write, send])).toMatchObject({
    claimCheck: 'failed', claims: [{ verdict: 'confirmed' }, { verdict: 'failed' }, { verdict: 'unconfirmed' }]
  })
})
