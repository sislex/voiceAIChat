import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { inspectCliDownload, executeJournal } from './release-train-run.mjs'

const sha = 'a'.repeat(40)
const old = 'b'.repeat(40)
for (const [status, runs] of [
  ['unchanged', []],
  ['update', [{ head_sha: sha, status: 'completed', conclusion: 'success' }]],
  ['ci-failed', [{ head_sha: sha, status: 'completed', conclusion: 'failure' }]],
  ['ci-pending', [{ head_sha: sha, status: 'in_progress' }]],
  ['ci-pending', [{ head_sha: old, status: 'completed', conclusion: 'success' }]],
  ['ci-unavailable', null],
]) {
  test('CLI release ' + status + ' ' + (runs?.[0]?.status ?? ''), async () => {
    const pinned = status === 'unchanged' ? sha : old
    const requests = []
    const cli = await inspectCliDownload(pinned, async path => {
      requests.push(path)
      if (path === '/repos/sislex/cli/commits/dev') return { sha }
      if (!runs) throw Error('private-test-token')
      return { workflow_runs: runs }
    })
    assert.deepEqual(cli, { status, sha: runs ? sha : pinned })
    assert.equal(requests.length, pinned === sha ? 1 : 2)
    if (requests.length === 2) assert.ok(requests[1].endsWith('head_sha=' + sha))
    const directory = mkdtempSync(join(tmpdir(), 'cli-release-'))
    try {
      const actions = []
      const journal = { id: 'release', owners: [], results: {}, fromDev: true, cli,
        core: { count: status === 'update' ? 0 : 1 } }
      await executeJournal(journal, directory, async action => { actions.push(action) })
      assert.deepEqual(actions, ['pin', 'coreGate', 'corePush', 'preflight', 'branch'])
      assert.equal(journal.status, 'completed')
      assert.ok(!JSON.stringify(journal).includes('private-test-token'))
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
}
