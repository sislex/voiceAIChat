// A demo page on another origin may call only the speech proxy, and without cookies.
import { describe, expect, it } from 'vitest'
import { setupRestHarness } from './restHarness.js'

const harness = setupRestHarness({ env: { VC_SPEECH_CORS_ORIGINS: 'http://localhost:4200' } })
const origin = 'http://localhost:4200'
const preflight = (url: string) => harness.app.inject({ method: 'OPTIONS', url,
  headers: { origin, 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' } })

describe('speech-only CORS origins', () => {
  it('allows the speech proxy without credentials', async () => {
    const response = await preflight('/api/speech-runner/v1/stt/v1/health')
    expect(response.statusCode).toBe(204)
    expect(response.headers['access-control-allow-origin']).toBe(origin)
    expect(response.headers['access-control-allow-credentials']).toBeUndefined()
  })

  it('keeps every other API closed to that origin', async () => {
    for (const url of ['/api/session/login', '/api/settings', '/api/model-runner/v1/health']) {
      const response = await preflight(url)
      expect(response.statusCode).toBe(403)
      expect(response.headers['access-control-allow-origin']).toBeUndefined()
    }
  })
})
