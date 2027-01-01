import type { FastifyInstance } from 'fastify'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { buffer } from 'node:stream/consumers'
import { gzipSync } from 'node:zlib'

// tar-stream 2 is a Core dependency without bundled declarations.
const tar: { pack(): NodeJS.ReadableStream & {
  entry(header: { name: string; mode: number; mtime: Date }, data: Buffer): void
  finalize(): void
} } = createRequire(import.meta.url)('tar-stream')

const archivePath = '/cli/sislexa-cli.tgz'

const manifest = readFileSync(new URL('../../cli-download/manifest.json', import.meta.url))
const { version, gitHead } = JSON.parse(manifest.toString())

async function buildArchive() {
  const main = await readFile(new URL('../../cli-download/main.js', import.meta.url))
  const pack = tar.pack()
  const mtime = new Date(0)
  pack.entry({ name: 'package/package.json', mode: 0o644, mtime }, manifest)
  pack.entry({ name: 'package/dist/main.js', mode: 0o755, mtime }, main)
  pack.finalize()
  return gzipSync(await buffer(pack))
}

// This value appears in HTML and shell source. Accept only HTTPS DNS names and ports.
function site(url: string | null, host: string) {
  try {
    const origin = new URL(url || 'https://' + host).origin
    if (/^https:\/\/[a-z0-9.-]+(:\d+)?$/.test(origin)) return origin
  } catch { /* invalid public URL */ }
}

function unix(origin: string, os: string) {
  return `#!/bin/sh
set -eu
fail() {
  echo "Sislexa CLI: $1. Manual installation: ${origin}/cli#manual" >&2
  exit 1
}
[ "$(uname -s)" = "${os}" ] || fail "Wrong OS"
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 22 ? 0 : 1)' || fail "Node.js 22+ required"
command -v npm >/dev/null || fail "npm required"
npm install --global --ignore-scripts '${origin}${archivePath}' || fail "npm installation failed"
"$(npm prefix --global)/bin/sislexa" --version || fail "CLI verification failed"
echo "Installed. Run sislexa login --url ${origin}"
`
}

function windows(origin: string) {
  return `$ErrorActionPreference = 'Stop'
try {
  $major = node.exe -p "process.versions.node.split('.')[0]"
  if ($LASTEXITCODE -ne 0 -or [int]$major -lt 22) { throw 'Node.js 22+ required' }
  npm.cmd install --global --ignore-scripts '${origin}${archivePath}'
  if ($LASTEXITCODE -ne 0) { throw 'npm installation failed' }
  $prefix = npm.cmd prefix --global
  if ($LASTEXITCODE -ne 0) { throw 'npm prefix failed' }
  & (Join-Path $prefix 'sislexa.cmd') --version
  if ($LASTEXITCODE -ne 0) { throw 'CLI verification failed' }
  Write-Output 'Installed. Run sislexa.cmd login --url ${origin}'
} catch {
  throw "Sislexa CLI: $_. Manual installation: ${origin}/cli#manual"
}
`
}

const installers = {
  'macos.sh': { title: 'macOS · Terminal', script: (origin: string) => unix(origin, 'Darwin') },
  'linux.sh': { title: 'Linux · Terminal', script: (origin: string) => unix(origin, 'Linux') },
}

function instructions(origin: string) {
  const sections = Object.entries(installers).map(([file, { title }]) => {
    const url = origin + '/cli/install-' + file
    const command = `(script=$(curl -fsS '${url}') || { echo 'Manual installation: ${origin}/cli#manual' &gt;&amp;2; exit 1; }; sh -c "$script")`
    return `<h2>${title}</h2><pre><code>${command}</code></pre><a href="${url}">Посмотреть установщик</a>`
  }).join('')
  return `<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Установка Sislexa CLI</title>
<style>body{font:17px/1.5 system-ui;max-width:52rem;margin:auto;padding:2rem;color:#17233c}pre{white-space:pre-wrap;overflow-wrap:anywhere;background:#eef3fa;padding:1rem;border-radius:.6rem;user-select:all}a{color:#1555b0}</style>
<h1>Установка Sislexa CLI</h1>
<p>Версия ${version} (${gitHead.slice(0, 7)})</p>
<p>Нужны <a href="https://nodejs.org/">Node.js 22 или новее и npm</a>, доступ на запись в глобальный каталог npm и его команды в PATH. На macOS и Linux нужен curl.</p>
<p>Скопируйте одну команду для своей системы. Она установит только CLI.
Установка агента требует отдельного подтверждения разрешений после входа или при первом запуске в папке.</p>
<h2>Windows · cmd и PowerShell</h2>
<pre><code>npm.cmd install --global --ignore-scripts ${origin}${archivePath}</code></pre>
<p>Проверьте установку командой <code>sislexa.cmd --version</code>. Менять политику запуска PowerShell не нужно.</p>
${sections}
<h2 id="manual">Ручная установка</h2>
<p>Если защита системы заблокировала установщик, оставьте её включённой. Если политика организации разрешает, <a href="${archivePath}" download>скачайте архив CLI</a> и выполните в папке загрузки (в PowerShell используйте npm.cmd и sislexa.cmd).</p>
<pre>npm install --global --ignore-scripts ./sislexa-cli.tgz
sislexa --version</pre>
<h2>Вход</h2><pre>sislexa login --url ${origin}</pre>
<p>Введите личный токен только по запросу в терминале.</p></html>`
}

export function registerCliInstallRoutes(app: FastifyInstance, publicUrl: string | null) {
  let archive: Promise<Buffer> | undefined
  app.get(archivePath, async (_, reply) => {
    archive ??= buildArchive().catch(error => { archive = undefined; throw error })
    return reply.header('Cache-Control', 'no-store').type('application/gzip').send(await archive)
  })
  function register(path: string, render: (origin: string) => string, mime: string) {
    app.get(path, (req, reply) => {
      const origin = site(publicUrl, req.headers.host ?? '')
      if (!origin) return reply.code(400).send('HTTPS public URL required')
      return reply.header('Cache-Control', 'no-store').header('X-Content-Type-Options', 'nosniff')
        .type(mime + '; charset=utf-8').send(render(origin))
    })
  }
  register('/cli', instructions, 'text/html')
  register('/cli/install-windows.ps1', windows, 'text/plain')
  for (const [file, { script }] of Object.entries(installers)) {
    register('/cli/install-' + file, script, 'text/plain')
  }
}
