import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:net'
import { spawnSync } from 'node:child_process'
import { lockDevState, assertDevPortsFree, requireSuccess, corePreparationScript } from './public-dev-bootstrap.mjs'
import { testUsersScript } from './public-build.mjs'

test('a state is exclusively owned until released and can be restarted', () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-lock-'))
  try {
    const unlock = lockDevState(dir)
    assert.throws(() => lockDevState(dir), /already in use/)
    unlock()
    lockDevState(dir)()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
test('occupied service ports reject preparation and temporary reservations are released', async () => {
  const server = createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try { await assert.rejects(assertDevPortsFree([0, port]), /already in use/) }
  finally { await new Promise(resolve => server.close(resolve)) }
  await assertDevPortsFree([port])
})
test('failed, signalled and unspawnable preparation cannot report success', () => {
  for (const result of [{status:1}, {status:null, signal:'SIGTERM'}, {status:0, error:new Error('spawn')}])
    assert.throws(() => requireSuccess(result, 'Core database preparation'), /Core database preparation failed/)
  requireSuccess({status:0}, 'Core')
})
test('Core preparation waits for schema readiness and closes after success or failure', () => {
  const dir = mkdtempSync(join(tmpdir(), 'public-bootstrap-'))
  try {
    const module = join(dir, 'core.mjs'), output = join(dir, 'events.json')
    writeFileSync(module, `
import {writeFileSync} from 'node:fs'
const events=[]
export class VoiceChatDb {
  ready = Promise.resolve().then(()=>events.push('ready'))
  settings = {setAppConfig:async(k,v)=>{
    if(events[0]!=='ready')throw Error('not ready')
    events.push([k,v])
    if(process.env.FAIL_PREP)throw Error('injected failure')
  }}
  close(){events.push('closed');writeFileSync(process.env.OUTPUT,JSON.stringify(events))}
}`)
    for (const fail of ['', '1']) {
      const result = spawnSync(process.execPath, ['--input-type=module','-e',corePreparationScript(pathToFileURL(module).href,'developer')],
        {env:{...process.env, OUTPUT:output, FAIL_PREP:fail},encoding:'utf8'})
      assert.equal(result.status, fail ? 1 : 0)
      const events=JSON.parse(readFileSync(output,'utf8'))
      assert.equal(events[0],'ready')
      assert.equal(events.at(-1),'closed')
      if (!fail) assert.deepEqual(events.slice(1,-1),[['signup.enabled','1'],['signup.role','developer']])
    }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
test('Identity tariff preparation can run without creating test accounts and always closes', () => {
  const dir=mkdtempSync(join(tmpdir(),'public-identity-prep-'))
  try {
    const module=join(dir,'identity.mjs'), output=join(dir,'events.json')
    writeFileSync(module, `
import {writeFileSync} from 'node:fs'
const events=[]
export async function openIdentityStore(){
  return {store:{},sql:{run:async(sql,args)=>{events.push(args);if(process.env.FAIL_PREP)throw Error('tariff failed')}},
  close:async()=>{events.push('closed');writeFileSync(process.env.OUTPUT,JSON.stringify(events))}}
}`)
    for (const fail of ['', '1']) {
      const result=spawnSync(process.execPath,['--input-type=module','-e',testUsersScript(pathToFileURL(module).href,{capabilities:['chat.use'],seed:false})],
        {env:{...process.env,OUTPUT:output,FAIL_PREP:fail},encoding:'utf8'})
      assert.equal(result.status,fail?1:0)
      assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),[[JSON.stringify(['chat.use']),'standard'],'closed'])
    }
  } finally {rmSync(dir,{recursive:true,force:true})}
})

test('spawn errors are handled before yielding; an unexpected clean exit is also a failure', async () => {
  const { spawnLoggedService } = await import('./public-dev-bootstrap.mjs')
  const dir=mkdtempSync(join(tmpdir(),'public-spawn-'))
  try {
    for (const cmd of [['sislexa-command-that-does-not-exist'],[process.execPath,'-e','process.exit(0)']]) {
      const errors=[]
      const child=spawnLoggedService({name:'probe',cmd,cwd:dir,env:{}},join(dir,'service.log'),message=>errors.push(message))
      await new Promise(resolve=>child.once('close',resolve))
      assert.equal(errors.length,1)
      assert.match(errors[0],/could not start|exited with 0/)
    }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('installation never changes a nonempty directory or its contents', async () => {
  const { install } = await import('./public-build.mjs')
  const dir=mkdtempSync(join(tmpdir(),'public-existing-'))
  try {
    writeFileSync(join(dir,'keep.txt'),'existing data')
    await assert.rejects(install({mode:'dev',state:dir}),/must be empty/)
    assert.equal(readFileSync(join(dir,'keep.txt'),'utf8'),'existing data')
  } finally {rmSync(dir,{recursive:true,force:true})}
})
