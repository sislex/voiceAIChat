#!/usr/bin/env python3
"""Update sislexa.by to the Core version running on production. Runs on the build machine, needs neither SSH nor the operator's Mac.

Commands go through the Sislexa agents of the servers; the image goes through the private registry, so the site
downloads only changed layers. A failed update returns the previous version.

  sislexa-by-update            update and print the progress
  sislexa-by-update --start    the same in the background, one JSON line at once
  sislexa-by-update --status   one JSON line about the last update
Installed as ~/.sislexa/bin/sislexa-by-update; the operator of Sislexa and the release chain call it.
"""
import base64, fcntl, json, os, re, shutil, ssl, subprocess, sys, time, urllib.request
PROJECT = 'e3dea006-b6f7-45ea-8fa3-97502501456d'
SITE = 'd2c87da8-9def-499d-bc66-f098a3c5e647'
LOG = os.path.expanduser('~/.sislexa/worktrees/site-update.log')
LOCK = os.path.expanduser('~/.sislexa/state/site-update.lock')
IMAGE = 'ghcr.io/sislex/sislexa-core'
UP = ('docker compose -p sislexa-public -f deploy/docker-compose.yml -f deploy/compose.identity-external.yml -f deploy/compose.storage-external.yml '
      '--env-file state/.env up -d --no-build voicechat billing')
API = os.path.expanduser('~/.local/bin/sislexa-api')

def step(text): print('==', time.strftime('%H:%M'), text, flush=True)
def fail(text): step('FAILED: ' + text); sys.exit(1)

def run(agent, command, check=True):
    body = json.dumps({'command': command, 'timeoutMs': 60000})
    for attempt in range(4):
        out = subprocess.run([API, 'POST', f'/api/agents/{agent}/exec?projectId={PROJECT}', body], capture_output=True, text=True)
        try: data = json.loads(out.stdout, strict=False)
        except ValueError: data = {}
        if 'exitCode' in data: break
        time.sleep(10)  # Production may be restarting: the request did not reach the agent.
    else: raise RuntimeError('agent did not answer: ' + (out.stdout + out.stderr)[-200:])
    if check and data['exitCode'] != 0: raise RuntimeError(data.get('output', '')[-400:])
    return data.get('output', '').strip()

def job(agent, name, command, minutes):
    """A long command runs detached: one agent request lives for a minute."""
    log = f'/tmp/{name}.log'
    run(agent, f"rm -f {log}; nohup sh -c '({command}) > {log} 2>&1; echo JOB-EXIT $? >> {log}' > /dev/null 2>&1 < /dev/null &")
    for _ in range(minutes * 6):
        time.sleep(10)
        tail = run(agent, f'tail -3 {log}', check=False)
        if 'JOB-EXIT' in tail:
            if 'JOB-EXIT 0' not in tail: raise RuntimeError(tail)
            return
    raise RuntimeError(f'{name} did not finish in {minutes} min')

def build(version, commit, api, data, target):
    """The same commit as production, built here: the registry key of production may only read."""
    env = dict(os.environ, PATH=os.path.expanduser('~/.local/bin') + ':/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin')
    repo, tree = os.path.expanduser('~/.sislexa/worktrees/core-pub'), os.path.expanduser('~/.sislexa/worktrees/site-image')
    log = open(os.path.expanduser('~/.sislexa/worktrees/site-image.log'), 'w')
    def sh(*command, cwd=repo, ok=False, minutes=20):
        code = subprocess.run(command, cwd=cwd, env=env, stdout=log, stderr=log, timeout=minutes * 60).returncode
        if code and not ok: raise RuntimeError(f'{" ".join(command[:3])} failed, see site-image.log')
        return code == 0
    if sh('docker', 'manifest', 'inspect', target, ok=True): return
    has_colima = shutil.which('colima', path=env['PATH']) is not None
    started = has_colima and not sh('colima', 'status', ok=True)
    if started: sh('colima', 'start')
    try:
        if has_colima:
            # amd64 runs under Rosetta; QEMU crashes at random.
            sh('colima', 'ssh', '--', 'sudo', 'sh', '-c', '[ -e /proc/sys/fs/binfmt_misc/rosetta ] && [ -x /mnt/lima-rosetta/rosetta ] && '
               '[ -e /proc/sys/fs/binfmt_misc/qemu-x86_64 ] && echo -1 > /proc/sys/fs/binfmt_misc/qemu-x86_64; true', ok=True)
        sh('git', 'fetch', '-q', 'origin', commit)
        sh('git', 'worktree', 'remove', '--force', tree, ok=True)
        sh('git', 'worktree', 'add', '-q', '--detach', tree, commit)
        arguments = {'VC_APPLICATION_VERSION': version, 'VC_APPLICATION_COMMIT': commit,
                     'VC_APPLICATION_API_VERSION': api, 'VC_APPLICATION_DATA_VERSION': data}
        command = ['docker', 'build', '--platform', 'linux/amd64', '--target', 'server-runtime', '-t', target]
        for key, value in arguments.items(): command += ['--build-arg', f'{key}={value}']
        for attempt in range(3):
            if sh(*command, '.', cwd=tree, ok=True, minutes=40): break
        else: raise RuntimeError('image build failed, see site-image.log')
        sh('docker', 'push', '-q', target, minutes=30)
    finally:
        sh('git', 'worktree', 'remove', '--force', tree, ok=True)
        if started: sh('colima', 'stop', ok=True)

def component(base):
    context = ssl.create_default_context()
    if 'sislexa.by' not in base: context.check_hostname = False; context.verify_mode = ssl.CERT_NONE  # Production answers by address.
    with urllib.request.urlopen(base + '/v1/component', timeout=10, context=context) as answer:
        item = json.load(answer)['application']; return item['version'], item['commit'], item['apiVersion'], item['dataVersion']

def healthy(version):
    for _ in range(36):
        try:
            if component('https://sislexa.by')[0] == version:
                with urllib.request.urlopen('https://sislexa.by/v1/ready', timeout=10) as answer:
                    if answer.status == 200: return True
        except Exception: pass
        time.sleep(5)
    return False

def versions():
    result = {}
    for name, base in (('prod', 'https://89.125.68.35'), ('site', 'https://sislexa.by')):
        try: result[name] = component(base)[0]
        except Exception: result[name] = None
    return result

os.makedirs(os.path.dirname(LOCK), exist_ok=True)
lock = open(LOCK, 'a')
try: fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB); free = True
except OSError: free = False
if '--status' in sys.argv:
    try: lines = open(LOG).read().strip().splitlines()[-6:]
    except OSError: lines = []
    last = lines[-1] if lines else ''
    state = 'running' if not free else 'none' if not lines else 'done' if 'done:' in last or 'already runs' in last else 'failed'
    print(json.dumps({'state': state, **versions(), 'log': lines}, ensure_ascii=False)); sys.exit(0)
if not free:
    if '--start' in sys.argv: print(json.dumps({'state': 'running', 'note': 'already started'})); sys.exit(0)
    fail('another update is running')
if '--start' in sys.argv:
    lock.close()
    subprocess.Popen([sys.executable, os.path.abspath(__file__)], stdin=subprocess.DEVNULL, stdout=open(LOG, 'w'), stderr=subprocess.STDOUT, start_new_session=True)
    print(json.dumps({'state': 'running', **versions()})); sys.exit(0)

version, commit, api, data = component('https://89.125.68.35')
old, old_commit = component('https://sislexa.by')[:2]
if not re.fullmatch(r'\d+\.\d+\.\d+', version + '') or not re.fullmatch(r'[0-9a-f]{40}', commit): fail('production reported no version')
if version == old and '--force' not in sys.argv: step(f'sislexa.by already runs {version}'); sys.exit(0)
step(f'sislexa.by {old} -> {version}')
target = f'{IMAGE}:{version}'
try:
    build(version, commit, api, data, target)
    step('image is in the registry')
    job(SITE, 'site-image-pull', f'for i in 1 2 3 4 5 6 7 8 9 10 11 12; do timeout 240 docker pull -q {target} && exit 0; sleep 10; done; exit 1', 55)  # The site loses connections to the registry; finished layers are kept.
    step('image is on the site')
except (RuntimeError, subprocess.TimeoutExpired) as error: fail(f'the site keeps {old}: {error}')
# Do not cut an answer on the site. The production runner is no signal: the operator who started this update answers there.
WAITING = ("select count(*) from (select distinct on (conversation_id) role, created_at from messages where created_at > "
           "(extract(epoch from now()) - 300) * 1000 order by conversation_id, created_at desc) m where role <> 'ai'")
WAITING_COMMAND = ('echo ' + base64.b64encode(WAITING.encode()).decode() + ' | base64 -d | docker exec -i sislexa-public-postgres-1 '
                   'sh -c \'psql -U "$POSTGRES_USER" -d sislexa -At\'')
for _ in range(30):
    try:
        if run(SITE, WAITING_COMMAND) == '0': break
    except RuntimeError as error: step(f'answers of the site are unknown, updating: {error}'); break
    time.sleep(10)
else: step('an answer has no end in 5 min, updating anyway')
env = '/root/.sislexa/public/state/.env'
def switch(source, number, revision):
    return run(SITE, f'cd /root/.sislexa/public && docker tag {source} voicechat-server:latest && '
        f"sed -i 's/^PUBLIC_CORE_VERSION=.*/PUBLIC_CORE_VERSION={number}/; s/^PUBLIC_CORE_COMMIT=.*/PUBLIC_CORE_COMMIT={revision}/' {env} && {UP} 2>&1 | tail -3")
try:
    run(SITE, f'cp -p {env} {env}.before-update && docker tag voicechat-server:latest voicechat-server:{old}')
    switch(target, version, commit); ok = healthy(version)
except RuntimeError as error: step(str(error)); ok = False
if not ok:
    step(f'the new version is not healthy, returning {old}')
    switch(f'voicechat-server:{old}', old, old_commit)
    fail('previous version is back' if healthy(old) else 'the site is down, previous version did not start')
# Keep the running version and the previous one; containers protect their images by themselves.
run(SITE, "docker images voicechat-server --format '{{.Tag}}' | grep -vxE 'latest|%s' | sed 's/^/voicechat-server:/' | xargs -r docker rmi; docker images %s --format '{{.Tag}}' | grep -vx '%s' | sed 's#^#%s:#' | xargs -r docker rmi" % (re.escape(old), IMAGE, version, IMAGE), check=False)
step(f'done: sislexa.by {version} healthy')
