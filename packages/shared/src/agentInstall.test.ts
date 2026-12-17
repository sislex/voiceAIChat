import { describe, it, expect } from 'vitest'
import { AGENT_UPDATE_PHASES, type AgentToServer } from './agentProtocol'
import { REST } from './protocol'

it('defines the update feed and the same encoded URL for starting and polling', () => {
  expect(REST.agentUpdate('a/b')).toBe('/api/agents/a%2Fb/update')
  const frames: AgentToServer[] = AGENT_UPDATE_PHASES.map(phase => ({ t: 'agent.updateProgress', phase }))
  expect(frames.map(frame => frame.t === 'agent.updateProgress' && frame.phase)).toEqual([
    'download', 'verified', 'new_started', 'new_online', 'old_stopped', 'rolled_back', 'error'
  ])
})
import {
  AGENT_OS_LIST,
  agentOsFromPlatform,
  installCommand,
  windowsInstallCommand,
  installScriptUrl,
  serverBaseFromConnection
} from './agentInstall'
import { encodeAgentConnection } from '@sislexa/agent-contracts'

const CONN = encodeAgentConnection({ server: 'wss://host.example/agent', token: 'tok123' })

describe('serverBaseFromConnection', () => {
  it('wss → https, только протокол и хост', () => {
    expect(serverBaseFromConnection(CONN)).toBe('https://host.example')
  })

  it('ws → http и порт сохраняется', () => {
    const c = encodeAgentConnection({ server: 'ws://10.0.0.5:8787/agent', token: 't' })
    expect(serverBaseFromConnection(c)).toBe('http://10.0.0.5:8787')
  })

  it('мусор — null', () => {
    expect(serverBaseFromConnection('не строка подключения')).toBeNull()
  })
})

describe('agentOsFromPlatform', () => {
  it('android важнее платформы (Termux рапортует linux)', () => {
    expect(agentOsFromPlatform('linux', true)).toBe('android')
  })

  it('остальные платформы', () => {
    expect(agentOsFromPlatform('win32')).toBe('windows')
    expect(agentOsFromPlatform('darwin')).toBe('macos')
    expect(agentOsFromPlatform('linux')).toBe('linux')
  })

  it('неизвестная — null (кнопку обновления не показываем)', () => {
    expect(agentOsFromPlatform('freebsd')).toBeNull()
  })
})

describe('installCommand — команда для копирования', () => {
  it('на каждую ОС из списка есть команда с её URL', () => {
    for (const os of AGENT_OS_LIST) {
      const cmd = installCommand(os.id, 'https://host.example', CONN)
      expect(os.name).toMatch(/^[A-Za-z]/) // название без эмодзи — идёт в aria-label
      expect(cmd).toContain(installScriptUrl(os.id, 'https://host.example'))
      expect(cmd).toContain(CONN)
      expect(cmd.includes('\n')).toBe(false) // команда обязана быть одной строкой
    }
  })

  it('unix — curl | bash со строкой подключения аргументом', () => {
    expect(installCommand('linux', 'https://h', CONN)).toBe(
      `curl -fsSLk https://h/api/agents/install-linux.sh | bash -s -- '${CONN}'`
    )
  })

  it('macOS — свой установщик, не linux', () => {
    expect(installCommand('macos', 'https://h', CONN)).toContain('install-macos.sh')
  })

  it('windows — cmd.exe without PowerShell, runs from cmd and PowerShell alike', () => {
    const cmd = installCommand('windows', 'https://h', CONN)
    expect(cmd).toBe(
      `cmd /d /c "cd /d %LOCALAPPDATA% && curl.exe -fsSLk https://h/api/agents/install-windows.cmd -o vc-agent-install.cmd && vc-agent-install.cmd ${CONN}"`
    )
    expect(cmd).not.toMatch(/powershell/i)
    // Only the outer quote pair: PowerShell 5.1 mangles nested quotes.
    expect(cmd.match(/"/g)).toHaveLength(2)
    expect(installCommand('windows', 'https://h')).toMatch(/vc-agent-install\.cmd"$/)
  })

  it('windowsInstallCommand appends extra arguments after the connection', () => {
    expect(windowsInstallCommand('https://h/i.cmd', '', '--detach')).toMatch(/vc-agent-install\.cmd --detach"$/)
  })

  it('без строки подключения аргумент опускается (обновление уже установленной машины)', () => {
    expect(installCommand('linux', 'https://h')).toBe(
      'curl -fsSLk https://h/api/agents/install-linux.sh | bash'
    )
    expect(installCommand('windows', 'https://h')).toContain('vc-agent-install.cmd"')
    expect(installCommand('windows', 'https://h')).not.toContain('""')
  })

  it('хвостовой слэш в базе не удваивается', () => {
    expect(installCommand('linux', 'https://h/', CONN)).toContain('https://h/api/agents')
  })
})
