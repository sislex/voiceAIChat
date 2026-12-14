import {test} from 'node:test'
import {mkdtempSync,writeFileSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createRequire} from 'node:module'
import {execFileSync} from 'node:child_process'
test('native Windows ACLs protect inherited credentials and reject Everyone', {skip:process.platform!=='win32'}, () => {
  const root=mkdtempSync(join(tmpdir(),'minimal-native-acl-'))
  try {
    const ts=createRequire(import.meta.url)('typescript')
    for (const name of ['windowsPrivate','files']) {
      const source=readFileSync(new URL('../packages/component-runtime/src/'+name+'.ts',import.meta.url),'utf8')
      writeFileSync(join(root,name+'.js'),ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.ES2022,target:ts.ScriptTarget.ES2022}}).outputText)
    }
    writeFileSync(join(root,'package.json'),JSON.stringify({type:'module'}))
    writeFileSync(join(root,'test.mjs'),"\nimport {mkdirSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs'\nimport {tmpdir} from 'node:os'\nimport {join} from 'node:path'\nimport {execFileSync} from 'node:child_process'\nimport assert from 'node:assert/strict'\nimport {protectWindowsDirectory,assertWindowsPrivate} from './windowsPrivate.js'\nimport {assertPrivate,readSecret} from './files.js'\nconst root=mkdtempSync(join(tmpdir(),'sislexa-acl-check-'))\ntry {\n  protectWindowsDirectory(root)\n  assertPrivate(root,true)\n  const nested=join(root,'nested');mkdirSync(nested)\n  assertPrivate(nested,true)\n  const file=join(nested,'credential')\n  const dummy='sc1_'+'a'.repeat(32)+'_'+'b'.repeat(43)\n  writeFileSync(file,dummy)\n  assertPrivate(file)\n  assert.equal(readSecret(file),dummy)\n  execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`\n$ErrorActionPreference='Stop'\n$p=$env:TEST_ACL_FILE\n$a=Get-Acl -LiteralPath $p\n$s=New-Object System.Security.Principal.SecurityIdentifier('S-1-1-0')\n$r=New-Object System.Security.AccessControl.FileSystemAccessRule($s,'Read','Allow')\n$a.AddAccessRule($r)\nSet-Acl -LiteralPath $p -AclObject $a\n`],{env:{...process.env,TEST_ACL_FILE:file},stdio:'pipe'})\n  assert.throws(()=>assertWindowsPrivate(file),/private owner-controlled Windows ACL/)\n  assert.throws(()=>readSecret(file),/private owner-controlled Windows ACL/)\n  console.log('Windows native ACL: private directory, inherited child ACL, credential read and broad-access rejection PASS')\n} finally {rmSync(root,{recursive:true,force:true})}\n")
    execFileSync(process.execPath,[join(root,'test.mjs')],{stdio:'pipe'})
  } finally {rmSync(root,{recursive:true,force:true})}
})
