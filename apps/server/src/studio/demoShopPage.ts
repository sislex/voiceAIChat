import { REST, STUDIO_CART_PATH } from '@voicechat/shared'

export const shopPage = `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>[Demo] Studio shop</title>
<style>
body { max-width: 52rem; margin: 3rem auto; font: 16px system-ui; color: #172430 }
input,select,button { padding: .5rem; margin: .25rem; font: inherit }
pre { background: #edf5f5; padding: 1rem; overflow: auto }
</style>
<h1>[Demo] Studio shop</h1>
<p>Sandbox only. All prices in cents. No checkout.</p>
<label>Team ID <input id="team"></label><label>Project ID <input id="project"></label>
<button id="refresh">Refresh</button>
<pre id="state"></pre>
<select id="product" aria-label="Product"></select>
<select id="target" aria-label="Target">
<option>preview</option><option>store</option><option>edit</option>
<option>conflict</option><option>forbidden</option>
</select>
<button id="plan">Plan</button><button id="execute">Add one</button>
<p><label>Conversation ID <input id="conversation"></label>
<button id="apply">Apply latest model answer to preview</button></p>
<pre id="result" aria-live="polite"></pre>
<script>
const el = id => document.getElementById(id)
const show = (id, value) => el(id).textContent = JSON.stringify(value, null, 2)
async function request(url, body) {
  const headers = { accept: 'application/json' }
  if (el('team').value) headers['x-sislexa-tenant-id'] = el('team').value.trim()
  if (body) {
    headers['content-type'] = 'application/json'
    const { csrf } = await request('${REST.sessionMe}')
    headers['x-vc-csrf'] = csrf
    headers['x-csrf-token'] = csrf
  }
  const response = await fetch(url, { method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body) })
  if (!response.ok) throw Error(response.status + ' ' + await response.text())
  return response.json()
}
async function refresh() {
  const projectId = el('project').value.trim()
  const state = await request(location.pathname + (projectId ? '?projectId=' + encodeURIComponent(projectId) : ''))
  show('state', state)
  if (!el('product').length) for (const id of Object.keys(state.products)) el('product').add(new Option(id, id))
}
async function action(id) {
  if (id !== 'refresh') {
    const target = el('target').value
    const input = id === 'apply'
      ? await request(location.pathname + '?conversationId=' + encodeURIComponent(el('conversation').value.trim()))
      : { selection: { productId: el('product').value }, projectId: el('project').value.trim() || undefined,
          ...(target === 'preview' ? { page: 'preview' }
            : target === 'conflict' ? { page: 'preview', goal: { target: 'store' } }
            : target === 'forbidden' ? { mode: 'chat', goal: { target: 'store' } }
            : { goal: { target } }),
          operationId: id === 'execute' ? crypto.randomUUID() : undefined }
    if (!input.dialogue && id === 'apply') throw Error('Enter a conversation ID')
    if (id === 'apply') el('project').value = ''
    show('result', await request('${STUDIO_CART_PATH}', input))
  }
  await refresh()
}
function run(id) {
  el('result').textContent = ''
  action(id).catch(error => el('result').textContent = error.message)
}
for (const button of document.querySelectorAll('button')) button.onclick = () => run(button.id)
run('refresh')
</script></html>`
