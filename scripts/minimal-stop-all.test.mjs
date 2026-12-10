import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePids, listenerPids, stopPid } from './minimal-stop-all.mjs'
import { DEV_PORTS } from './public-build.mjs'

test('PID parsing ignores empty and invalid values and deduplicates IPv4/IPv6 listeners', () => {
  assert.deepEqual(parsePids('42\r\n42\n0\n-1\nwrong\n55'), [42, 55])
})
test('Windows lookup restricts discovery to all reserved dev ports', () => {
  const pids = listenerPids('win32', (cmd, args) => {
    assert.equal(cmd, 'powershell.exe')
    for (const port of Object.values(DEV_PORTS)) assert.ok(args.at(-1).includes(String(port)))
    assert.ok(args.at(-1).includes('-State Listen'))
    return { status: 0, stdout: '100\r\n200', stderr: '' }
  })
  assert.deepEqual(pids, [100, 200])
})
test('Unix lookup includes listening TCP sockets only and treats empty lsof output as no listeners', () => {
  assert.deepEqual(listenerPids('linux', (cmd, args) => {
    assert.equal(cmd, 'lsof')
    assert.ok(args.includes('-sTCP:LISTEN'))
    assert.equal(args.filter(arg => arg.startsWith('-iTCP:')).length, Object.keys(DEV_PORTS).length)
    return { status: 1, stdout: '', stderr: '' }
  }), [])
  assert.throws(() => listenerPids('linux', () => ({ error: Error('ENOENT') })), /lsof is required/)
})
test('termination targets a single process tree on Windows and escalates explicitly', () => {
  const calls = []
  stopPid(123456, true, 'win32', (cmd, args) => { calls.push([cmd, args]); return { status: 0 } })
  assert.deepEqual(calls, [['taskkill', ['/PID', '123456', '/T', '/F']]])
  assert.throws(() => stopPid(process.pid), /command itself/)
})
test('Unix termination tolerates already-exited listeners but reports permission failures', () => {
  const signals = []
  stopPid(123456, false, 'linux', undefined, (pid, signal) => signals.push(signal))
  stopPid(123456, true, 'linux', undefined, (pid, signal) => signals.push(signal))
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'])
  stopPid(123456, false, 'linux', undefined, () => { throw Object.assign(Error(), { code: 'ESRCH' }) })
  assert.throws(() => stopPid(123456, false, 'linux', undefined, () => { throw Object.assign(Error('denied'), { code: 'EPERM' }) }), /denied/)
})
