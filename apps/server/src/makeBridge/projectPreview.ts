import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { evaluateAgentCommand } from '@sislexa/agent-contracts'
import { parseProjectStandPreview, type ProjectStandPreview } from '@voicechat/shared'
import type { VoiceChatDb } from '../db/database.js'
import type { MachinesService } from '../machines/service.js'
import type { CommandGate } from '../agents/commandGate.js'
import { shellQuote } from '../util/shell.js'

export type PreviewMachines = Pick<MachinesService, 'exec' | 'isOnline' | 'policyOf'>
export type ProjectPreviewStatus = 'stopped' | 'starting' | 'running' | 'failed'

export interface ProjectPreviewRunResult {
  status: ProjectPreviewStatus
  phase?: 'installing'
  exitCode?: number | null
  logs?: string
  error?: string
}

// The detached supervisor survives the short machine RPC and records install/dev failures.
const PREVIEW_SUPERVISOR = String.raw`
const fs = require('node:fs'), cp = require('node:child_process'), crypto = require('node:crypto'), path = require('node:path');
const a = JSON.parse(process.argv[1]);
const report = value => {
  const temp = a.progressFile + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temp, a.progressFile);
};
const fingerprint = () => {
  const hash = crypto.createHash('sha256');
  for (const name of ['package.json', 'npm-shrinkwrap.json', 'package-lock.json']) {
    hash.update(name);
    if (fs.existsSync(name)) hash.update(fs.readFileSync(name));
  }
  return hash.digest('hex');
};
const run = command => new Promise(resolve => {
  const child = cp.spawn(command, { shell: true, stdio: ['ignore', 1, 2], env: process.env });
  child.once('error', error => { console.error(error.message); resolve(127); });
  child.once('exit', (code, signal) => { if (signal) console.error('Signal: ' + signal); resolve(code); });
});
(async () => {
  if (fs.existsSync('package.json')) {
    const marker = path.join('node_modules', '.sislexa-preview-dependencies');
    let installed = '';
    try { installed = fs.readFileSync(marker, 'utf8'); } catch {}
    if (!fs.existsSync('node_modules') || installed !== fingerprint()) {
      if (!a.allowInstall) throw new Error('preview_command_forbidden');
      report({ phase: 'installing' });
      // Preserve npm diagnostics even when the parent environment or npmrc configures silent logging.
      const code = await run(fs.existsSync('npm-shrinkwrap.json') || fs.existsSync('package-lock.json') ? 'npm --loglevel=error ci' : 'npm --loglevel=error install');
      if (code !== 0) { report({ status: 'failed', exitCode: code }); return; }
      fs.mkdirSync('node_modules', { recursive: true });
      fs.writeFileSync(marker, fingerprint());
    }
  }
  report({ phase: 'starting' });
  const code = await run(a.command);
  report({ status: 'failed', exitCode: code });
})().catch(error => { console.error(error.message); report({ status: 'failed', exitCode: null }); });
`

// Only fixed programs and serialized arguments cross the exec shell. Logs stay private;
// the authorized stand panel receives a bounded tail on failure.
export const PROJECT_PREVIEW_PROGRAM = String.raw`
const fs = require('node:fs'), path = require('node:path'), cp = require('node:child_process'), os = require('node:os'), http = require('node:http'), net = require('node:net');
const a = JSON.parse(Buffer.from(process.argv[1], 'base64').toString());
const fail = code => { throw new Error(code) };
const inside = (root, target) => target === root || target.startsWith(root + path.sep);
const alive = pid => { if (!pid) return false; try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } };
const listening4 = (port, host) => new Promise(done => { const s = net.connect({ host, port }); const end = v => { s.destroy(); done(v) }; s.setTimeout(1000, () => end(false)); s.once('connect', () => end(true)); s.once('error', () => end(false)) });
const ready4 = (port, p, host) => new Promise(done => { const r = http.get({ host, port, path: p || '/', timeout: 1000 }, res => { res.resume(); done(true) }); r.on('timeout', () => { r.destroy(); done(false) }); r.on('error', () => done(false)) });
// Dev servers on localhost often bind only ::1 (macOS); the agent tunnel falls back the same way.
const listening = async port => (await listening4(port, '127.0.0.1')) || listening4(port, '::1');
const ready = async (port, p) => (await ready4(port, p, '127.0.0.1')) || ready4(port, p, '::1');
const rel = (value, missing) => {
  const relative = value || '.';
  if (path.isAbsolute(relative) || relative.includes('\\') || relative.split('/').some(p => p === '..' || p.toLowerCase() === '.git')) fail('path_outside_working_copy');
  const target = path.resolve(root, relative);
  if (!inside(root, target)) fail('path_outside_working_copy');
  let segment = root;
  for (const part of path.relative(root, target).split(path.sep).filter(Boolean)) {
    segment = path.join(segment, part);
    try { if (fs.lstatSync(segment).isSymbolicLink()) fail('path_outside_working_copy') } catch (e) { if (e.code !== 'ENOENT' || !missing) throw e }
  }
  let cursor = target;
  while (true) { try { fs.lstatSync(cursor); break } catch (e) { if (e.code !== 'ENOENT' || !missing) throw e; cursor = path.dirname(cursor) } }
  if (!inside(root, fs.realpathSync(cursor))) fail('path_outside_working_copy');
  return target;
};
let root;
(async () => {
  if (typeof a.root !== 'string' || !path.isAbsolute(a.root) || !/^[A-Za-z0-9_-]+$/.test(a.id || '')) fail('path_outside_working_copy');
  root = fs.realpathSync(a.root);
  if (a.action === 'check') {
    const target = rel(a.relative, a.allowMissing);
    // Writes may target new nested paths (template .github/workflows/*); parents are created only
    // after rel() proved every existing segment is inside the root and none is a symlink.
    if (a.createParents) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (!inside(root, fs.realpathSync(path.dirname(target)))) fail('path_outside_working_copy');
    }
    const stat = fs.existsSync(target) ? fs.statSync(target) : null;
    if (stat?.isFile() && stat.size > 2 * 1024 * 1024) fail('file_too_large');
    return { root, target, directory: stat?.isDirectory() || false };
  }
  const home = os.homedir();
  const data = path.join(home, '.sislexa', 'agent', 'data');
  const dir = path.join(data, 'project-previews');
  // A compatibility link from ~/.voicechat to data already exposes the same directory.
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })) {
    const legacy = path.join(home, '.voicechat', 'project-previews');
    if (fs.lstatSync(legacy, { throwIfNoEntry: false })?.isDirectory()) {
      fs.mkdirSync(data, { recursive: true, mode: 0o700 });
      try { fs.renameSync(legacy, dir); } catch (error) {
        if (error.code !== 'ENOENT' || !fs.existsSync(dir)) throw error;
      }
    }
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.chmodSync(dir, 0o700);
  const stateFile = path.join(dir, a.id + '.json'), logFile = path.join(dir, a.id + '.log'), progressFile = path.join(dir, a.id + '.progress');
  let state = null;
  try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) } catch {}
  const save = value => fs.writeFileSync(stateFile, JSON.stringify(value), { mode: 0o600 });
  const kill = () => {
    if (state?.pid && alive(state.pid)) {
      try { process.kill(-state.pid, 'SIGTERM') } catch {}
      // Dev servers such as nx serve may ignore SIGTERM; escalate after 5 s.
      for (let i = 0; i < 50 && alive(state.pid); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      if (alive(state.pid)) { try { process.kill(-state.pid, 'SIGKILL') } catch {} }
    }
    try { fs.unlinkSync(stateFile) } catch {} try { fs.unlinkSync(progressFile) } catch {} state = null };
  const status = async () => {
    const port = state?.port ?? a.port;
    if (await ready(port, a.readinessPath)) return { status: 'running', adopted: !state?.pid };
    if (!state) return { status: 'stopped' };
    let progress = {};
    try { progress = JSON.parse(fs.readFileSync(progressFile, 'utf8')); } catch {}
    if (progress.status === 'failed' || (state.pid && !alive(state.pid))) {
      let logs = '';
      try {
        const fd = fs.openSync(logFile, 'r'), size = fs.fstatSync(fd).size;
        const buffer = Buffer.alloc(Math.min(size, 8192));
        fs.readSync(fd, buffer, 0, buffer.length, Math.max(0, size - buffer.length)); fs.closeSync(fd);
        logs = buffer.toString('utf8').split(/\r?\n/).slice(-30).join('\n');
      } catch {}
      return { status: 'failed', exitCode: progress.exitCode ?? null, logs };
    }
    return { status: state.pid ? 'starting' : 'stopped', ...(progress.phase === 'installing' ? { phase: 'installing' } : {}) };
  };
  if (a.action === 'status') return status();
  if (a.action === 'stop') { kill(); return { status: 'stopped' } }
  if (a.action !== 'start') fail('invalid_action');
  if (typeof a.command !== 'string' || !a.command || /[\0\r\n]/.test(a.command) || !Number.isInteger(a.port)) fail('preview_invalid_config');
  if (state && state.hash === a.hash && (alive(state.pid) || !state.pid)) {
    const current = await status();
    if (current.status === 'running' || current.status === 'starting') return current;
  }
  if (state && state.hash !== a.hash) { kill(); await new Promise(r => setTimeout(r, 500)) }
  if (await listening(a.port)) {
    // Someone else's server already answers on the port: adopt it, never kill it.
    state = { pid: null, port: a.port, hash: a.hash, startedAt: Date.now() }; save(state);
    return status();
  }
  const cwd = rel(a.workdir, false);
  if (fs.realpathSync(cwd) !== cwd || !fs.statSync(cwd).isDirectory()) fail('path_outside_working_copy');
  try { fs.unlinkSync(progressFile) } catch {}
  const fd = fs.openSync(logFile, 'w', 0o600); fs.chmodSync(logFile, 0o600);
  const child = cp.spawn(process.execPath, ['-e', ${JSON.stringify(PREVIEW_SUPERVISOR)}, JSON.stringify({ command: a.command, progressFile, allowInstall: a.allowInstall })], { cwd, detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, PORT: String(a.port) } });
  child.unref(); fs.closeSync(fd);
  state = { pid: child.pid, port: a.port, hash: a.hash, startedAt: Date.now() }; save(state);
  return { status: 'starting' };
})().then(result => process.stdout.write(JSON.stringify(result)),
  e => { process.stdout.write(JSON.stringify({ error: e.code === 'ENOENT' ? 'path_outside_working_copy' : e.message })); process.exitCode = 1 });
`

export async function previewCommand(machines: Pick<MachinesService, 'exec'>, user: string, agent: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const payload = Buffer.from(JSON.stringify(args)).toString('base64')
  // Keep the fixed program compact and out of Windows/Git Bash command-line quoting.
  // Pop its argument so the existing process.argv[1] payload stays intact.
  const program = gzipSync(PROJECT_PREVIEW_PROGRAM).toString('base64')
  const bootstrap = "eval(require('node:zlib').gunzipSync(Buffer.from(process.argv.pop(), 'base64')).toString('utf8'))"
  const result = await machines.exec(agent, 'node -e ' + shellQuote(bootstrap) + ' ' + shellQuote(payload) + ' ' + shellQuote(program), 60_000, undefined, { source: 'console', userId: user })
    .catch(() => { throw new Error('machine_unavailable') })
  let value: Record<string, unknown> & { error?: string }
  try { value = JSON.parse(result.output) } catch { throw new Error('machine_unavailable') }
  if (value.error) throw new Error(value.error)
  if (result.exitCode !== 0 || result.timedOut) throw new Error('machine_unavailable')
  return value
}

function fail(statusCode: number, message: string): never {
  throw Object.assign(new Error(message), { statusCode })
}

interface Deps {
  db: VoiceChatDb
  machines: PreviewMachines
  gate: CommandGate
  /** Core stand proxy listener ports; a preview may never claim one. */
  reservedPorts: number[]
}

/** Preview stands of ordinary web projects: an owner-configured dev command on a project machine. */
export class ProjectPreviews {
  constructor(private readonly deps: Deps) {}

  static previewStandId(agentId: string): string { return 'pp-' + agentId }
  static agentOf(standId: string): string | null { return standId.startsWith('pp-') && standId.length > 3 ? standId.slice(3) : null }
  previewStandId(agentId: string): string { return ProjectPreviews.previewStandId(agentId) }

  parse(input: unknown): ProjectStandPreview | null { return parseProjectStandPreview(input, this.deps.reservedPorts) }

  async config(projectId: string): Promise<ProjectStandPreview | null> {
    return this.parse(await this.deps.db.projects.getProjectStandPreview(projectId))
  }

  /** Machine working copy root of a project member's usable machine (same rule as Make project adapters). */
  async machine(user: string, projectId: string, agentId: string) {
    const project = await this.deps.db.projects.getProject(user, projectId)
    if (!project) fail(404, 'project_not_found')
    const machine = project.machines.find(m => m.canUse && m.agentId === agentId)
    const root = machine?.directories?.projectWorkdir.path || machine?.path
    if (!machine || !root) fail(403, 'stand_machine_forbidden')
    return { project, machine, root }
  }

  private async run(user: string, projectId: string, agentId: string, action: 'start' | 'status' | 'stop') {
    const config = await this.config(projectId)
    if (!config) throw new Error('preview_command_missing')
    const { root } = await this.machine(user, projectId, agentId)
    const status = await this.runAt(user, agentId, action, {
      id: projectId, root, command: config.command, port: config.port, workdir: config.workdir ?? '.', readinessPath: config.readinessPath, projectId
    })
    return { standId: this.previewStandId(agentId), status, root }
  }

  /**
   * Runs the fixed preview program against an explicit absolute root (a project working copy or a
   * user stand folder). Callers authorize the machine first; this applies the command gate and
   * machine policy on start. `id` names the private state/log files under ~/.sislexa/agent/data/project-previews.
   */
  async runAt(user: string, agentId: string, action: 'start' | 'status' | 'stop', target: {
    id: string; root: string; command: string; port: number; workdir?: string; readinessPath?: string; projectId?: string | null
  }, details?: (result: ProjectPreviewRunResult) => void): Promise<ProjectPreviewStatus> {
    let allowInstall = false
    if (!this.deps.machines.isOnline(agentId)) throw new Error('machine_unavailable')
    if (action === 'start') {
      const verdict = await this.deps.gate({ command: target.command, userId: user, projectId: target.projectId ?? null, source: 'console' })
      const policy = this.deps.machines.policyOf(agentId)
      allowInstall = true
      for (const command of ['npm --loglevel=error ci', 'npm --loglevel=error install']) {
        const install = await this.deps.gate({ command, userId: user, projectId: target.projectId ?? null, source: 'console' })
        if (!install.allowed || (policy && !evaluateAgentCommand(policy, command).allowed)) allowInstall = false
      }
      if (!verdict.allowed || (policy && !evaluateAgentCommand(policy, target.command).allowed)) throw new Error('preview_command_forbidden')
    }
    const workdir = target.workdir ?? '.'
    const hash = createHash('sha256').update(JSON.stringify([target.command, target.port, workdir])).digest('hex')
    const result = await previewCommand(this.deps.machines, user, agentId, {
      action, id: target.id, root: target.root, port: target.port, workdir, readinessPath: target.readinessPath, hash,
      ...(action === 'start' ? { command: target.command, allowInstall } : {})
    })
    const status = (['stopped', 'starting', 'running', 'failed'] as const).find(s => s === result.status) ?? 'failed'
    details?.({ status, ...(result.phase === 'installing' ? { phase: 'installing' as const } : {}),
      ...(typeof result.exitCode === 'number' || result.exitCode === null ? { exitCode: result.exitCode } : {}),
      ...(typeof result.logs === 'string' ? { logs: result.logs } : {}) })
    return status
  }

  start(user: string, projectId: string, agentId: string) { return this.run(user, projectId, agentId, 'start') }
  status(user: string, projectId: string, agentId: string) { return this.run(user, projectId, agentId, 'status') }
  stop(user: string, projectId: string, agentId: string) { return this.run(user, projectId, agentId, 'stop') }

  /** Root-contained path check for Make files/git on the preview working copy. */
  async check(user: string, agentId: string, root: string, relative: string, allowMissing = false, createParents = false) {
    const result = await previewCommand(this.deps.machines, user, agentId, { action: 'check', id: 'check', root, relative, allowMissing, ...(createParents ? { createParents } : {}) })
    return result as { root: string; target: string; directory: boolean }
  }

  /** StandProxy resolver for `pp-` stand ids. */
  async target(user: string, projectId: string, standId: string): Promise<{ machineId: string; gatewayPort: number }> {
    const agentId = ProjectPreviews.agentOf(standId)
    if (!agentId) fail(404, 'stand_not_found')
    const config = await this.config(projectId)
    if (!config) fail(404, 'stand_not_found')
    await this.machine(user, projectId, agentId)
    return { machineId: agentId, gatewayPort: config.port }
  }
}
