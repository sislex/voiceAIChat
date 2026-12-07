import { execFileSync } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'

export interface PrivateAcl {
  owner: string
  user: string
  rules: Array<{ sid: string; allow: boolean; inheritedOnly: boolean; rights: number }>
}
export function isPrivateAcl(acl: PrivateAcl): boolean {
  const trusted = new Set([acl.user, 'S-1-5-18', 'S-1-5-32-544'])
  return Boolean(acl.user) && trusted.has(acl.owner) && acl.rules.some(rule =>
    rule.sid === acl.user && rule.allow && !rule.inheritedOnly && rule.rights !== 0) &&
    acl.rules.every(rule => !rule.allow || rule.inheritedOnly || rule.rights === 0 || trusted.has(rule.sid))
}
function powershell(script: string, path: string): string {
  const executable = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return execFileSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: 15000,
    env: { ...process.env, SISLEXA_PRIVATE_PATH: path }, stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}
const identity = `
$ErrorActionPreference = 'Stop'
$p = $env:SISLEXA_PRIVATE_PATH
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
`
/** Only for a newly created installation root; descendants inherit this private ACL. */
export function protectWindowsDirectory(path: string): void {
  if (process.platform !== 'win32') return
  powershell(identity + `
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetOwner($user)
$acl.SetAccessRuleProtection($true, $false)
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($user, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
$acl.AddAccessRule($rule)
Set-Acl -LiteralPath $p -AclObject $acl
`, path)
}
const aclQuery = identity + `
$acl = Get-Acl -LiteralPath $p
$rules = @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) | ForEach-Object {
  @{sid=$_.IdentityReference.Value; allow=($_.AccessControlType -eq 'Allow'); inheritedOnly=(($_.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0); rights=[int]$_.FileSystemRights}
})
@{owner=$acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value; user=$user.Value; rules=$rules} | ConvertTo-Json -Compress -Depth 4
`
/** How long a passed ACL check is trusted for an unchanged file. */
export const PRIVATE_ACL_TTL_MS = 60_000
export interface PrivateAclProbe {
  /** Identity of the file state the verdict belongs to; NTFS moves the change time when the ACL is rewritten. */
  stamp: (path: string) => string
  read: (path: string) => PrivateAcl
  now: () => number
}
const systemProbe: PrivateAclProbe = {
  stamp: path => { const stat = lstatSync(path, { bigint: true }); return `${stat.ino}:${stat.ctimeNs}` },
  read: path => JSON.parse(powershell(aclQuery, path)) as PrivateAcl,
  now: () => Date.now()
}
/**
 * Every credential read asks for this check and a PowerShell start takes hundreds of milliseconds of
 * blocked event loop, so a passed verdict is reused for an unchanged file for a short time. Failures are
 * never cached.
 */
export function createPrivateAclCheck(probe: PrivateAclProbe = systemProbe): (path: string) => void {
  const passed = new Map<string, { stamp: string; until: number }>()
  return path => {
    const stamp = probe.stamp(path)
    const known = passed.get(path)
    if (known && known.stamp === stamp && probe.now() < known.until) return
    passed.delete(path)
    if (!isPrivateAcl(probe.read(path))) throw Error('Component credentials require a private owner-controlled Windows ACL')
    passed.set(path, { stamp, until: probe.now() + PRIVATE_ACL_TTL_MS })
  }
}
export const assertWindowsPrivate = createPrivateAclCheck()
