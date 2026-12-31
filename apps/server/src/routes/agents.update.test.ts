import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { detachedUnixUpdate, updatesItself, windowsDetachedUpdate } from './agents.js'

describe('agent update command', () => {
  it('starts the installer in its own session on hosts with and without setsid', async () => {
    const home = mkdtempSync(join(tmpdir(), 'agent-update-'))
    try {
      const marker = join(home, 'session')
      // The child reports whether it leads its own session (sid === pid).
      const command = `python3 -c "import os; open('${marker}','w').write(str(os.getsid(0)==os.getpid()))"`
      const output = execFileSync('/bin/sh', ['-c', detachedUnixUpdate(command)], { env: { ...process.env, HOME: home }, encoding: 'utf8' })
      expect(output.trim()).toBe('update-started')
      for (let i = 0; i < 50 && !readMarker(marker); i++) await new Promise(resolve => setTimeout(resolve, 100))
      expect(readMarker(marker)).toBe('True')
    } finally { rmSync(home, { recursive: true, force: true }) }
  })
  it('falls back to perl when setsid is missing', () => {
    expect(detachedUnixUpdate('true')).toMatch(/command -v setsid .*perl -MPOSIX -e 'POSIX::setsid\(\); exec @ARGV' nohup bash -lc/)
  })
})

function readMarker(path: string): string | undefined {
  try { return readFileSync(path, 'utf8') } catch { return undefined }
}

it('updates Windows agents that cannot switch versions through the installer', () => {
  expect(updatesItself('windows', '0.33.1')).toBe(false)
  expect(updatesItself('windows', '0.34.1')).toBe(true)
  expect(updatesItself('macos', '0.33.1')).toBe(true)
  expect(updatesItself('linux', '0.29.0')).toBe(false)
})

describe('windows agent update command', () => {
  const url = 'https://h/api/agents/install-windows.cmd'

  it('runs the cmd installer detached through Git Bash without MSYS path conversion', () => {
    const command = windowsDetachedUpdate(url, { shell: 'C:\\Git\\bin\\bash.exe' })
    expect(command).toBe(
      `MSYS2_ARG_CONV_EXCL='*' cmd /d /c "cd /d %LOCALAPPDATA% && curl.exe -fsSLk ${url} -o vc-agent-install.cmd && vc-agent-install.cmd --detach"`
    )
    expect(command).not.toMatch(/powershell/i)
  })

  it('runs the same line directly when the agent executes through cmd.exe', () => {
    const command = windowsDetachedUpdate(url, { shell: 'cmd.exe', shellDegraded: true })
    expect(command).toMatch(/^cmd \/d \/c "/)
    expect(command).toContain('--detach"')
  })

  it('keeps the PowerShell path for agents without shell telemetry', () => {
    const command = windowsDetachedUpdate(url, {})
    expect(command).toMatch(/^powershell -NoProfile/)
    expect(command).toContain('https://h/api/agents/install-windows.ps1')
  })
})
