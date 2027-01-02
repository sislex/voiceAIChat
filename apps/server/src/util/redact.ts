/** Values that look like credentials never reach the journal or a tool answer. */
const SECRET = /(gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9-]{20,}|Bearer\s+[A-Za-z0-9._~+/-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g

export function redact<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null).replace(SECRET, '<hidden>')) as T
}
