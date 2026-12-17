import test from 'node:test'
import assert from 'node:assert/strict'
import { orphanRoots } from './make-ports.mjs'
import { DEV_PORTS } from './public-build.mjs'

const workspace = 'F:/ChatAI'
const started = 100000
function fixture() {
  const processes = [], ports = []
  for (const [service, command] of Object.entries({
    identity: 'npx-cli.js" tsx apps/server/src/index.ts',
    billing: 'npx-cli.js" tsx src/main.ts',
    storage: 'npx-cli.js" tsx watch src/main.ts',
    node: 'npm-cli.js" run start -w @sislexa/file-storage'
  })) {
    const pid = 100 + processes.length
    const node = { name: 'node.exe', time: started + 3000 }
    processes.push({ ...node, pid, parent: 50, cmd: command },
      { ...node, pid: pid + 1, parent: pid, cmd: workspace + '/' + service + '/node_modules/tsx/dist/loader.mjs' })
    ports.push({ port: DEV_PORTS[service], pid: pid + 1 })
  }
  return { processes, ports }
}

test('select only the matching dev roots, including dual-stack port records', () => {
  const group = fixture()
  group.ports.push(group.ports[0])
  assert.deepEqual([...orphanRoots(group, workspace, started).keys()], [100, 102, 104, 106])
})

for (const [reason, change] of Object.entries({
  incomplete: g => g.ports.pop(),
  activeUI: g => g.ports.push({port: DEV_PORTS.ui, pid: 800}),
  otherWorkspace: g => { g.processes[1].cmd = 'D:/other/identity/node_modules/tsx/dist/loader.mjs' },
  unrelatedListener: g => { g.processes[0].cmd = 'unrelated' },
  differentLaunch: g => { g.processes[0].time = started - 1000 },
  liveParent: g => g.processes.push({pid: 50, parent: 1, name: 'cmd.exe', time: started}),
  conflictingOwners: g => g.ports.push({port: DEV_PORTS.identity, pid: 300})
})) {
  test('refuse cleanup for ' + reason, () => {
    const group = fixture()
    change(group)
    assert.equal(orphanRoots(group, workspace, started), null)
  })
}
