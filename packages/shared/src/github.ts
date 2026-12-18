/** GitHub credentials are write-only. REST exposes metadata only. */
export type GithubMode = 'sislexa' | 'own'
export interface GithubAccess { mode: GithubMode; login?: string; tokenLast4?: string; expiresAt?: string; permissionsOk?: boolean }
export interface GithubAccessInput { mode: GithubMode; token?: string }
export interface GithubVerification { login: string; permissionsOk: boolean; expiresAt?: string }
export interface MakeProjectDefaults {
  visibility: 'public' | 'private'; owner: GithubMode; template: string; machineId?: string; pages: boolean
}
export const DEFAULT_MAKE_PROJECT_DEFAULTS: MakeProjectDefaults = {
  visibility: 'public', owner: 'sislexa', template: 'html', pages: false,
}
export type GithubErrorCode = 'github_token_invalid' | 'github_token_expired' | 'github_token_unavailable'
  | 'github_insufficient_scope' | 'repo_name_taken' | 'agent_offline'
  | 'agent_git_missing' | 'push_rejected' | 'pages_requires_public' | 'rate_limited'
  | 'github_own_unavailable' | 'github_app_unavailable' | 'github_unavailable'
export interface GithubCreateRepository {
  projectRef: string; name: string; description?: string; owner?: GithubMode
  visibility: 'public' | 'private'; token?: string
}
export interface GithubRepository {
  projectRef: string; owner: string; name: string; mode: GithubMode
  visibility: 'public' | 'private'; htmlUrl: string; cloneUrl: string
}
export interface GithubPagesStatus { url?: string; status: string }
export interface GithubCredential {
  credential: { host: 'github.com'; username: 'x-access-token'; password: string }
  owner: string
  /** Delivery lease, not the expiration of a user-owned PAT. Never persist this response. */
  expiresAt: string
}
export interface GitRunRequest {
  cwd: string; args: string[]; credential: GithubCredential['credential']; timeoutMs: number
}
export interface GitRunResult { exitCode: number; stdout: string; stderr: string }
export const GIT_RUN_REQUEST_TYPES = ['git.run'] as const
export const GIT_RUN_RESPONSE_TYPES = ['git.result', 'git.run.result', 'git.run.error'] as const
export type GitRunRequestMessage = GitRunRequest & { t: 'git.run'; requestId: string }
export type GitRunResponseMessage =
  | { t: 'git.result'; requestId: string; exitCode: number | null; stdout: string; stderr: string; error?: 'agent_git_missing' | 'cwd_forbidden' | 'timeout' }
  | { t: 'git.run.result'; requestId: string; result: GitRunResult }
  | { t: 'git.run.error'; requestId: string; code: GithubErrorCode; message: string }
/** Internal Make-to-Core port, behind authenticated Make RPC. */
export interface GithubMakeCore {
  githubCreateRepository(userId: string, input: GithubCreateRepository): Promise<GithubRepository>
  githubCredentialFor(userId: string, projectRef: string): Promise<GithubCredential>
  githubPagesEnable(userId: string, projectRef: string): Promise<GithubPagesStatus>
  githubPagesStatus(userId: string, projectRef: string): Promise<GithubPagesStatus>
  makeProjectDefaults(userId: string): Promise<MakeProjectDefaults>
  githubGitRun(userId: string, projectRef: string, input: { machineId: string; cwd: string; args: string[]; timeoutMs: number }): Promise<GitRunResult>
}
