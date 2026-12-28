// Фильтр «только чтение» для фазы плана CI-рана. Рабочая копия живёт на машине
// пользователя, и единственный доступ модели к ней — remote-bash MCP. Поэтому в
// плане мост не отключается целиком, а пропускает исследование и отклоняет всё,
// что меняет состояние. Best-effort по паттернам, а не песочница — цель в том,
// чтобы план оставался планом, а не в защите от злонамеренной команды.

/** Убирает безобидные редиректы (в /dev/null и 2>&1) — иначе их примут за запись в файл. */
function stripHarmlessRedirects(command: string): string {
  return command.replace(/\d*>>?\s*\/dev\/null/g, ' ').replace(/\d*>&\d*/g, ' ')
}

/** Команды, меняющие файлы, пакеты или процессы. Граница слева — начало, пробел или разделитель. */
const MUTATING_RE =
  /(^|[\s;&|(])(rm|rmdir|mv|cp|dd|truncate|tee|mkdir|touch|chmod|chown|chgrp|ln|install|patch|npm|npx|yarn|pnpm|make|docker|systemctl|service|kill|pkill|apt|apt-get|pip|pip3)\b/i

// Match git after a path or shell separator, including global options with values.
const GIT_COMMAND = /\bgit(?:\.exe)?\s+(?:(?:-C|-c|--git-dir|--work-tree|--namespace|--config-env)\s+(?:"[^"]*"|'[^']*'|\S+)\s+|-\S+\s+)*["']?([\w-]+)/gi
const GIT_MUTATING = /^(add|commit|checkout|switch|restore|reset|clean|merge|rebase|push|pull|stash|apply|cherry-pick|revert|rm|mv)$/i
const GIT_INSPECTION = /^(status|log|show|diff|diff-tree|ls-files|ls-tree|rev-parse|rev-list|grep|blame|describe|shortlog|version|help)$/i

function changesGit(command: string, copy = false) {
  for (const [, verb] of command.matchAll(GIT_COMMAND)) {
    if (copy ? !GIT_INSPECTION.test(verb) : GIT_MUTATING.test(verb)) return true
  }
  return false
}

/** Guard against model mistakes, not a sandbox. Shell expansion and program effects are not simulated. */
export function evaluatePlanCopyCommand(command: string, cwd: string): PlanModeVerdict {
  if (changesGit(command, true)) return { allowed: false, reason: 'git-команда может изменить репозиторий' }
  const denied = { allowed: false, reason: 'Выход за пределы рабочей копии плана запрещён' }
  const root = cwd.replace(/\\/g, '/').replace(/\/+$/, '')
  for (const part of stripHarmlessRedirects(command).split(/[;&|\n]/)) {
    const words = part.match(/"[^"]*"|'[^']*'|>>?|[^\s>"']+/g)?.map(w => w.replace(/^["']|["']$/g, '')) ?? []
    const cd = words.indexOf('cd')
    if (cd >= 0 && !words.slice(cd + 1).some(w => !w.startsWith('-'))) return denied
    const writes = words.some(w => /^(rm|rmdir|mv|cp|dd|truncate|tee|mkdir|touch|chmod|chown|chgrp|ln|install|patch|sed|perl|rsync)$/.test(w))
    for (const [i, word] of words.entries()) {
      const output = /^(?:>|>>|-o|--output|--outDir)$/.test(words[i - 1] ?? '') || /^(?:--output|--outDir)=/.test(word)
      if (!writes && cd < 0 && !output) continue
      const path = word.replace(/^[\w-]+=/, '').replace(/\\/g, '/')
      if (path.split('/').includes('..') || /^(?:~|\$HOME|\$\{HOME\})/.test(path)) return denied
      if (/^(?:[a-z]:)?\//i.test(path) && path !== root && !path.startsWith(root + '/') &&
          !/^\/(?:private\/)?tmp(?:\/|$)/.test(path)) return denied
    }
  }
  return { allowed: true }
}

const SED_INPLACE_RE = /\bsed\b[^|;&]*\s-i\b/i

export interface PlanModeVerdict {
  allowed: boolean
  reason?: string
}

/** Разрешена ли команда в фазе плана (только чтение рабочей копии). */
export function evaluatePlanModeCommand(command: string): PlanModeVerdict {
  const cmd = stripHarmlessRedirects(command.trim())
  if (SED_INPLACE_RE.test(cmd)) return { allowed: false, reason: 'sed -i изменяет файлы' }
  if (changesGit(cmd)) return { allowed: false, reason: 'git-команда меняет состояние репозитория' }
  const m = MUTATING_RE.exec(cmd)
  if (m) return { allowed: false, reason: `команда «${m[2]}» изменяет состояние` }
  if (/>>?/.test(cmd)) return { allowed: false, reason: 'перенаправление вывода в файл' }
  return { allowed: true }
}
