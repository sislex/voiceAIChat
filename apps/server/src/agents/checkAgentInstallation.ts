import { statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// The installers entry point eagerly re-exports the Windows module on every OS.
export function checkAgentInstallation(
  packageDir = dirname(createRequire(import.meta.url).resolve('@sislexa/agent/package.json'))
): void {
  const installer = join(packageDir, 'installers', 'windowsInstall.ts')
  if (!statSync(installer, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(
      `[server] Установщики агента недоступны. Повреждена зависимость @sislexa/agent — отсутствует файл ${installer}. ` +
        'Проверьте целостность пакета и журнал карантина антивируса (например, Dr.Web).'
    )
  }
}
