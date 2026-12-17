import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadConfig } from './config.js'

describe('Core data directory', () => {
  let home: string
  let legacy: string
  let dir: string
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'core-home-'))
    legacy = join(home, '.voicechat-server')
    dir = join(home, '.sislexa', 'server')
  })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it('uses the new default in an empty home', () => {
    expect(loadConfig({ HOME: home }).dataDir).toBe(dir)
    expect(existsSync(legacy)).toBe(false)
  })

  it('moves legacy data once and keeps the new directory authoritative', () => {
    mkdirSync(legacy)
    writeFileSync(join(legacy, 'voicechat.db'), 'original')
    expect(loadConfig({ HOME: home }).dataDir).toBe(dir)
    expect(existsSync(legacy)).toBe(false)
    mkdirSync(legacy)
    writeFileSync(join(legacy, 'voicechat.db'), 'other')
    expect(loadConfig({ HOME: home }).dataDir).toBe(dir)
    expect(readFileSync(join(dir, 'voicechat.db'), 'utf8')).toBe('original')
  })

  it('leaves legacy data alone with an explicit override', () => {
    mkdirSync(legacy)
    const custom = join(home, 'custom')
    expect(loadConfig({ HOME: home, VC_DATA_DIR: custom }).dataDir).toBe(custom)
    expect(existsSync(legacy)).toBe(true)
    expect(existsSync(dir)).toBe(false)
  })

  it('keeps linked storage accessible independently of the old link', () => {
    mkdirSync(join(home, 'storage'))
    writeFileSync(join(home, 'storage', 'secret'), 'saved')
    symlinkSync('storage', legacy, 'dir')
    expect(loadConfig({ HOME: home }).dataDir).toBe(dir)
    rmSync(legacy)
    expect(readFileSync(join(dir, 'secret'), 'utf8')).toBe('saved')
  })
})
