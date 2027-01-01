import type { ModuleState } from '../../../../packages/knowledge/src/sources.js'
import { isCoreRepository, parseOwnerModules } from '../../../../packages/knowledge/src/ownerModules.js'
export { isCoreRepository, parseOwnerModules }

interface OwnerModuleRegistry {
  modules(): Promise<ModuleState[]>
  ensureSource(input: { id?: string; repository: string; ref?: string; path?: string; title?: string }): Promise<ModuleState>
  removeSource(id: string): Promise<boolean>
}

export async function reconcileOwnerModules(registry: OwnerModuleRegistry, markdown: string): Promise<ModuleState[]> {
  // Validate the entire map before mutating registrations.
  const sources = parseOwnerModules(markdown)
  for (const module of await registry.modules()) {
    if (module.id !== 'core' && module.repository && isCoreRepository(module.repository)) await registry.removeSource(module.id)
  }
  for (const source of sources) await registry.ensureSource({ ...source, repository: source.repository! })
  return registry.modules()
}
