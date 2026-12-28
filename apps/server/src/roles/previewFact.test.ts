import { expect, it } from 'vitest'
import { previewFact } from './previewFact.js'

const standOf = (page: string) => page.startsWith('http://127.0.0.1:28851/') ? 'http://localhost:31273' : undefined

it('names the stand behind the proxy address and stays silent about any other page', () => {
  expect(previewFact({ connected: true, page: { url: 'http://127.0.0.1:28851/#/chat', title: 'Чат' } }, standOf)?.fact)
    .toContain('открыт стенд http://localhost:31273: адрес http://127.0.0.1:28851/#/chat — его прокси')
  expect(previewFact({ page: { url: 'http://127.0.0.1:25273/api/preview/make/x/index.html' } }, standOf)).toBeUndefined()
  expect(previewFact({ page: null }, standOf)).toBeUndefined()
  expect(previewFact(undefined, standOf)).toBeUndefined()
})
