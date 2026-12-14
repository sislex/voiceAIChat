import { describe, expect, it } from 'vitest'
import { createPrivateAclCheck, isPrivateAcl, PRIVATE_ACL_TTL_MS, type PrivateAcl } from './windowsPrivate.js'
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
describe('Windows private ACL check reuse', () => {
  const probe = (verdict: () => PrivateAcl) => {
    const state = { stamp: '1:1', time: 0, reads: 0 }
    const check = createPrivateAclCheck({ stamp: () => state.stamp, now: () => state.time, read: () => { state.reads++; return verdict() } })
    return { state, check }
  }
  it('reads the ACL once for an unchanged file within the reuse window', () => {
    const { state, check } = probe(() => acl)
    check('a.token'); check('a.token'); check('a.token')
    expect(state.reads).toBe(1)
    check('b.token')
    expect(state.reads).toBe(2)
  })
  it('reads again after the window or when the file state changes', () => {
    const { state, check } = probe(() => acl)
    check('a.token')
    state.time = PRIVATE_ACL_TTL_MS
    check('a.token')
    expect(state.reads).toBe(2)
    state.stamp = '1:2'
    check('a.token')
    expect(state.reads).toBe(3)
  })
  it('never reuses a failed verdict and rejects a file whose ACL became open', () => {
    let current: PrivateAcl = { ...acl, rules: [own, { ...own, sid: 'S-1-1-0' }] }
    const { state, check } = probe(() => current)
    expect(() => check('a.token')).toThrow(/private owner-controlled/)
    expect(() => check('a.token')).toThrow(/private owner-controlled/)
    expect(state.reads).toBe(2)
    current = acl
    check('a.token')
    current = { ...acl, rules: [own, { ...own, sid: 'S-1-1-0' }] }
    state.stamp = '1:9'
    expect(() => check('a.token')).toThrow(/private owner-controlled/)
  })
})
