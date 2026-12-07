import { describe, expect, it } from 'vitest'
import { isPrivateAcl, type PrivateAcl } from './windowsPrivate.js'
const user = 'S-1-5-21-1-2-3-1001'
const own = { sid: user, allow: true, inheritedOnly: false, rights: 2032127 }
const acl: PrivateAcl = { owner: user, user, rules: [own] }
describe('Windows private credential ACL', () => {
  it('accepts owner access and trusted system administrators', () => {
    expect(isPrivateAcl(acl)).toBe(true)
    expect(isPrivateAcl({...acl,rules:[own,{...own,sid:'S-1-5-18'},{...own,sid:'S-1-5-32-544'}]})).toBe(true)
  })
  it('rejects other owners, null/empty access lists and access for other users', () => {
    expect(isPrivateAcl({...acl,owner:'S-1-5-21-9'})).toBe(false)
    expect(isPrivateAcl({...acl,rules:[]})).toBe(false)
    for (const sid of ['S-1-1-0','S-1-5-32-545','S-1-5-21-9']) {
      expect(isPrivateAcl({...acl,rules:[own,{...own,sid}]})).toBe(false)
    }
  })
})
