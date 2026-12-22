import { describe, expect, it } from 'vitest'
import { splitSpeechLanguages } from './splitSpeechLanguages.js'

describe('splitSpeechLanguages', () => {
 it('keeps one-script text whole', () => {
  expect(splitSpeechLanguages('Привет, как дела?')).toEqual(['Привет, как дела?'])
  expect(splitSpeechLanguages('Everything sounds better.')).toEqual(['Everything sounds better.'])
 })
 it('cuts at script changes and leaves punctuation on the previous phrase', () => {
  expect(splitSpeechLanguages('Открой файл README и запусти npm install.'))
   .toEqual(['Открой файл', 'README', 'и запусти', 'npm install.'])
  expect(splitSpeechLanguages('Скажи «hello world», пожалуйста.')).toEqual(['Скажи', '«hello world»,', 'пожалуйста.'])
 })
 it('keeps digits and symbols with the surrounding words', () => {
  expect(splitSpeechLanguages('В 2026 году GPT-5 вышел.')).toEqual(['В 2026 году', 'GPT-5', 'вышел.'])
 })
 it('bounds the number of phrases for alternating input', () => {
  const text = Array.from({ length: 200 }, (_, i) => (i % 2 ? 'a' : 'б')).join(' ')
  const parts = splitSpeechLanguages(text)
  expect(parts).toHaveLength(64)
  expect(parts.join(' ').replace(/\s+/g, ' ')).toBe(text)
 })
 it('returns nothing for blank text', () => {
  expect(splitSpeechLanguages('   ')).toEqual([])
 })
})
