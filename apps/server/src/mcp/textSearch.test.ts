import { expect, it } from 'vitest'
import { extendedPattern, nearText } from './textSearch.js'

it('reads both spellings of an alternative', () => {
  expect(extendedPattern('a\\|b')).toBe('a|b')
  expect(extendedPattern('a|b\\|c')).toBe('a|b\\|c')
  expect(extendedPattern('format\\(')).toBe('format\\(')
})

it('shows the place whose first line matches apart from its indent', () => {
  const file = 'one\n  const total = sum(items)\n  return total\nend'
  expect(nearText(file, 'const total = sum(items)\nreturn 0')).toBe('. Похожее место в файле, строка 2:\n  const total = sum(items)\n  return total\nend')
  expect(nearText(file, 'const missing = 1')).toBe('')
})
