import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

/** Same root convention as the release train; resolving paths never creates directories. */
export function sislexaRoot({ env = process.env, home = homedir() } = {}) {
  return resolve(env.SISLEXA_HOME?.trim() || join(home, '.sislexa'))
}

const warned = new Set()
/** Legacy compatibility only discovers existing copies; it never creates old paths or links. */
export function devWorkspace({ env = process.env, home = homedir(), warn = console.warn } = {}) {
  const preferred = join(sislexaRoot({ env, home }), 'dev')
  const legacy = join(home, 'sislexa-dev')
  if (!existsSync(preferred) && existsSync(legacy)) {
    if (!warned.has(legacy)) {
      warned.add(legacy)
      warn(`Sislexa: using legacy workspace ${legacy}; move it to ${preferred} (SISLEXA_HOME/dev).`)
    }
    return legacy
  }
  return preferred
}
