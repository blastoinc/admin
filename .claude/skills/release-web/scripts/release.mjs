#!/usr/bin/env node
// Releases Blasto web backends from the compiled bundles that CI built and tested.
// Only code and static assets change. Bindings, variables and secrets are inherited from the live Worker.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// Node's fetch ignores HTTPS_PROXY unless this is set at startup.
if (process.env.HTTPS_PROXY && !process.env.NODE_USE_ENV_PROXY) {
  const { status } = spawnSync(process.execPath, process.argv.slice(1), {
    stdio: 'inherit', env: { ...process.env, NODE_USE_ENV_PROXY: '1' }
  })
  process.exit(status ?? 1)
}

const ACCOUNT = '800765dbbe7b8b915065582c1aa36e1c'
const API = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/workers`
// In a cloud session the network proxy replaces this placeholder with the saved token.
const TOKEN = process.env.CLOUDFLARE_API_TOKEN || 'proxy-injected'

// Release order. core-safety is the front door for core, so both use the core hostname.
const SERVICES = {
  'core-safety': { dev: 'blastoinc-dev-core-safety', prod: 'blasto-core-safety', host: 'core', localBuild: true },
  admin: { dev: 'blastoinc-dev-admin', prod: 'blasto-admin', host: 'admin' },
  core: { dev: 'blastoinc-dev-core', prod: 'blasto-core', host: 'core' },
  vibe: { dev: 'blastoinc-dev-vibe', prod: 'blasto-vibe', host: 'vibe' },
  bots: { dev: 'blastoinc-dev-bots', prod: 'blasto-bots', host: 'bots' },
  pulse: { dev: 'blastoinc-dev-pulse', prod: 'blasto-pulse', host: 'pulse' },
  'command-center': {
    dev: 'blastoinc-dev-command', prod: 'command-center', host: 'command',
    // Must match [assets] in web/wrangler.toml. release stops if that section changes.
    assets: { run_worker_first: ['/api/*'] }, assetsToml: 'directory = "./dist"\nrun_worker_first = ["/api/*"]'
  }
}
// What must be up to date first: license checks come from admin, sign-in from core behind core-safety, and Bots and
// Pulse hand work to Vibe. Admin also signs in through core, but goes first because core needs its licenses.
// "needs" in .github/workflows/deploy.yml must match. test/release.test.js compares them.
const NEEDS = {
  'core-safety': [], admin: [], core: ['core-safety', 'admin'], vibe: ['core-safety', 'admin', 'core'],
  bots: ['core-safety', 'admin', 'core', 'vibe'], pulse: ['core-safety', 'admin', 'core', 'vibe'],
  'command-center': ['core-safety', 'admin', 'core'], website: ['admin']
}
// The deploy page runs on a commit of admin, so its own runs never count as checks.
const BUTTON = /(^|\/)deploy-(dev|production)\.yml$/
// The token of a workflow in admin reads only admin and public repositories. The others need DEPLOY_GITHUB_TOKEN.
const OPEN = ['admin', 'core-safety']
const RISKY = /(^|\/)(wrangler[^/]*\.(jsonc?|toml)|migrations\/.*)$/

const fail = message => { throw new Error(message) }
function gh(path, ...args) {
  const token = !OPEN.includes(path.split('/')[2]) && process.env.DEPLOY_GITHUB_TOKEN
  return execFileSync('gh', ['api', path, ...args], { maxBuffer: 1 << 28, env: token ? { ...process.env, GH_TOKEN: token } : process.env })
}
const ghJson = (...args) => JSON.parse(gh(...args).toString('utf8'))
const service = name => SERVICES[name] || fail(`Unknown service "${name}". Use one of: ${Object.keys(SERVICES).join(', ')}`)
const hostOf = (s, env) => `https://${s.host}${env === 'dev' ? '.dev' : ''}.blasto.dev`

async function cf(path, init = {}, token = TOKEN) {
  const response = await fetch(API + path, {
    ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers }, signal: AbortSignal.timeout(120000)
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.success) {
    fail(`Cloudflare ${init.method || 'GET'} ${path}: HTTP ${response.status} ${JSON.stringify(data.errors || [])}`)
  }
  return data.result
}
const postJson = (path, body, token) =>
  cf(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, token)

// The repository's public Git address works without GitHub API access.
const mainSha = name => execFileSync('git', ['ls-remote', `https://github.com/blastoinc/${name}`, 'refs/heads/main'],
  { encoding: 'utf8' }).split(/\s/)[0] || fail(`Could not read main of ${name}`)

async function live(worker) {
  const { deployments } = await cf(`/scripts/${worker}/deployments`)
  const [current] = deployments
  if (current.versions.length !== 1) fail(`${worker} is in a gradual rollout. Finish it first.`)
  const id = current.versions[0].version_id
  const version = await cf(`/scripts/${worker}/versions/${id}`)
  const notes = version.annotations || {}
  const sha = notes['workers/commit_sha'] || /main ([0-9a-f]{7,40})/.exec(notes['workers/message'] || '')?.[1] || ''
  return { id, sha, version, created: current.created_on }
}
const same = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a))

// The latest run of every workflow on the exact commit must be finished and green. Fine-grained tokens cannot read check runs.
function requireGreen(name, sha) {
  const { workflow_runs: all, total_count: total } = ghJson(`repos/blastoinc/${name}/actions/runs?head_sha=${sha}&per_page=100`)
  if (total > all.length) fail(`${name} has more than 100 workflow runs. Review them by hand.`)
  const runs = all.filter(r => !BUTTON.test(r.path) && !all.some(other => other.path === r.path && other.id > r.id))
  if (!runs.length) fail(`${name} ${sha.slice(0, 7)} has no CI checks.`)
  const bad = runs.filter(r => r.status !== 'completed' || !['success', 'skipped', 'neutral'].includes(r.conclusion))
  if (bad.length) fail(`${name} ${sha.slice(0, 7)} is not green: ${bad.map(r => `${r.name} ${r.conclusion || r.status}`).join(', ')}`)
}

function requireNoConfigChange(name, from, to) {
  if (!from) fail(`The live ${name} Worker does not record its commit. Review it by hand, then pass --config-reviewed.`)
  const { status, files = [] } = ghJson(`repos/blastoinc/${name}/compare/${from}...${to}`)
  if (!['ahead', 'identical'].includes(status)) fail(`Live ${name} (${from}) is not an ancestor of ${to}: ${status}`)
  if (files.length >= 300) fail(`${name} changed 300 or more files. Review them by hand, then pass --config-reviewed.`)
  const risky = files.map(f => f.filename).filter(f => RISKY.test(f))
  if (risky.length) fail(`${name} changed Worker configuration or migrations: ${risky.join(', ')}. Apply what they need, then pass --config-reviewed.`)
}

const walk = dir => readdirSync(dir, { withFileTypes: true, recursive: true })
  .filter(e => e.isFile()).map(e => join(e.parentPath, e.name))

function findBundle(name, sha) {
  const { workflow_runs: runs } = ghJson(`repos/blastoinc/${name}/actions/runs?head_sha=${sha}&per_page=100`)
  const run = runs.find(r => r.path.endsWith('dev-bundle.yml') && r.conclusion === 'success' && r.head_branch === 'main')
  if (!run) fail(`No successful "Dev stack bundle" run on main for ${name} ${sha.slice(0, 7)}. Run that workflow on main first.`)
  return ghJson(`repos/blastoinc/${name}/actions/runs/${run.id}/artifacts`).artifacts
    .find(a => a.name === 'dev-bundle' && !a.expired) || fail(`The ${name} bundle has expired. Run "Dev stack bundle" on main again.`)
}

function ciBundle(name, sha) {
  const artifact = findBundle(name, sha)
  const dir = mkdtempSync(join(tmpdir(), 'release-'))
  const zip = join(dir, 'bundle.zip')
  writeFileSync(zip, gh(`repos/blastoinc/${name}/actions/artifacts/${artifact.id}/zip`))
  execFileSync('unzip', ['-q', zip, '-d', join(dir, 'files')])
  return { dir, files: join(dir, 'files') }
}

// Bots imports its app icons as text, so its bundle has .svg modules.
const MODULES = { '.js': 'application/javascript+module', '.wasm': 'application/wasm', '.svg': 'text/plain' }
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain' }

async function uploadAssets(worker, root, config) {
  const files = new Map(), manifest = {}
  const out = { config: { ...config } }
  for (const file of walk(root)) {
    const path = '/' + relative(root, file).replaceAll('\\', '/')
    const bytes = readFileSync(file)
    if (path === '/_headers' || path === '/_redirects') { out.config[path.slice(1)] = bytes.toString('utf8'); continue }
    const type = MIME[extname(file)] || fail(`Add a content type for ${path}`)
    const hash = createHash('sha256').update(bytes).update(extname(file)).digest('hex').slice(0, 32)
    files.set(hash, { bytes, type }); manifest[path] = { hash, size: bytes.length }
  }
  if (!manifest['/index.html']) fail('The bundle has no index.html.')
  const session = await postJson(`/scripts/${worker}/assets-upload-session`, { manifest })
  out.jwt = session.jwt
  for (const bucket of session.buckets || []) {
    const form = new FormData()
    for (const hash of bucket) {
      const { bytes, type } = files.get(hash)
      form.append(hash, new Blob([bytes.toString('base64')], { type }), hash)
    }
    // Cloudflare wants the session token here. The proxy of a cloud session replaces it, which ends in HTTP 401.
    const result = await cf('/assets/upload?base64=true', { method: 'POST', body: form }, session.jwt).catch(error => {
      if (!error.message.includes('HTTP 401')) throw error
      fail(`Cloudflare refused the static files of ${worker}. A cloud session cannot upload them because its proxy replaces the upload token. Nothing was deployed. Use the deploy workflow. See "Command Center" in SKILL.md.`)
    })
    if (result?.jwt) out.jwt = result.jwt
  }
  return out
}

// The usual upload inherits settings and secrets from the newest version. After a rollback or an upload that never went
// live, that is not the live one. Cloudflare's newer endpoint can name the version to inherit from.
async function uploadVersion(worker, liveId, metadata, files) {
  const modules = files.map(file => ({
    name: basename(file), type: MODULES[extname(file)], bytes: readFileSync(file)
  }))
  const { items: [newest] } = await cf(`/scripts/${worker}/versions?per_page=1`)
  if (newest.id === liveId) {
    const form = new FormData()
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }))
    for (const { name, type, bytes } of modules) form.append(name, new Blob([bytes], { type }), name)
    return cf(`/scripts/${worker}/versions`, { method: 'POST', body: form })
  }
  const { annotations, assets, ...rest } = metadata
  const body = { ...rest, annotations: { 'workers/message': annotations['workers/message'] },
    bindings: metadata.bindings.map(b => b.type === 'inherit' ? { ...b, version_id: liveId } : b) }
  if (assets) {
    const { _headers, _redirects, ...config } = assets.config
    body.assets = { jwt: assets.jwt, config }
    for (const [name, text] of Object.entries({ _headers, _redirects })) {
      if (text) modules.push({ name, type: 'text/plain', bytes: Buffer.from(text) })
    }
  }
  body.modules = modules.map(m => ({ name: m.name, content_type: m.type, content_base64: m.bytes.toString('base64') }))
  return postJson(`/workers/${worker}/versions`, body)
}

const bindingKey = list => JSON.stringify(list.filter(b => b.type !== 'assets')
  .map(b => JSON.stringify(b, Object.keys(b).sort())).sort())

async function probe(origin) {
  const out = {}
  for (const path of ['/', '/healthz', '/api/health']) {
    const r = await fetch(origin + path, { redirect: 'manual', signal: AbortSignal.timeout(20000) })
    const text = await r.text()
    out[path] = r.status
    // A service in safe mode refuses writes but still answers 200.
    if (path === '/api/health') {
      try { const { ok, safe_mode } = JSON.parse(text); Object.assign(out, { ok, safe_mode }) } catch {}
    }
  }
  return out
}

const switchTo = (worker, id, message) => postJson(`/scripts/${worker}/deployments`, {
  strategy: 'percentage', versions: [{ version_id: id, percentage: 100 }], annotations: { 'workers/message': message }
})

// CI builds the default entry, which has no MySQL driver.
function requireNoHyperdrive(worker, { version }) {
  if (version.resources.bindings.some(b => b.type === 'hyperdrive')) {
    fail(`${worker} uses Hyperdrive, but the CI bundle has no MySQL driver. Release it by hand.`)
  }
}

// Turns the checkboxes of the deploy page into one command per backend, or stops before anything is live.
// Dev gets the top of main. Production gets the commit that dev runs.
async function plan(env, { reviewed: reviewedText = '', skip_order: skipOrder, version_id: undo = '', ...boxes }) {
  const place = env === 'dev' ? 'dev' : 'production'
  const say = line => {
    console.log(line)
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, line + '\n\n')
  }
  const set = (key, value) => process.env.GITHUB_OUTPUT && appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`)
  let ticked = Object.keys(NEEDS).filter(name => boxes[name] === true)
  if (!ticked.length) fail('Nothing is checked. Check at least one backend.')
  if (process.env.GITHUB_ACTIONS && process.env.GITHUB_REF !== 'refs/heads/main') fail('Choose the main branch and start again.')
  if (process.env.GITHUB_ACTIONS && !process.env.CLOUDFLARE_API_TOKEN) fail('Add the repository secret CLOUDFLARE_API_TOKEN first. See docs/DEPLOY.md.')

  if (undo) {
    if (ticked.length > 1 || ticked[0] === 'website') fail('To undo, check only the backend of that version ID. The website is undone by reverting the change on main.')
    if (!/^[0-9a-f-]{36}$/.test(undo)) fail(`"${undo}" is not a version ID.`)
    say(`Restoring ${ticked[0]} ${place} to version ${undo}.`)
    return set('commands', JSON.stringify({ [ticked[0]]: `rollback ${ticked[0]} ${env} ${undo}` }))
  }
  const reviewed = reviewedText.split(/[\s,]+/).filter(Boolean)
  const wrong = reviewed.filter(name => !SERVICES[name] || !ticked.includes(name))
  if (wrong.length) fail(`Reviewed configuration names something that is not checked: ${wrong.join(', ')}`)

  if (env === 'dev' && ticked.includes('website')) {
    const note = 'The website has no dev site, so nothing is deployed for it here. Use Deploy to production.'
    if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Website::${note}`)
    say(note)
    ticked = ticked.filter(name => name !== 'website')
  }
  const left = [...new Set(ticked.flatMap(name => NEEDS[name]))].filter(name => !ticked.includes(name))
  if (process.env.GITHUB_ACTIONS && !process.env.DEPLOY_GITHUB_TOKEN && [...ticked, ...left].some(name => !OPEN.includes(name))) {
    fail('Add the repository secret DEPLOY_GITHUB_TOKEN first. See docs/DEPLOY.md.')
  }
  const commands = {}, problems = [], current = []
  const state = async name => {
    const [now, dev] = await Promise.all([live(SERVICES[name][env]), env === 'prod' && live(SERVICES[name].dev)])
    const wanted = env === 'dev' ? ghJson(`repos/blastoinc/${name}/commits/main`).sha : dev.sha
    return { now, wanted }
  }
  for (const name of ticked) {
    if (name === 'website') {
      commands.website = 'publish'
      say('website: publishes the top of main after its own tests, because it has no dev site.')
      continue
    }
    try {
      const { now, wanted } = await state(name)
      if (!wanted) fail(`Dev does not record which commit of ${name} it runs. Release to dev first.`)
      if (same(now.sha, wanted)) { say(`${name}: already on ${wanted.slice(0, 7)}, nothing to do.`); current.push(name); continue }
      const { sha } = ghJson(`repos/blastoinc/${name}/commits/${wanted}`)
      if (!['ahead', 'identical'].includes(ghJson(`repos/blastoinc/${name}/compare/${sha}...main`).status)) fail(`${name} ${sha.slice(0, 7)} is not on main.`)
      requireGreen(name, sha)
      if (!reviewed.includes(name)) requireNoConfigChange(name, now.sha, sha)
      requireNoHyperdrive(SERVICES[name][env], now)
      if (SERVICES[name].localBuild) set('local_build', sha)
      else findBundle(name, sha)
      commands[name] = `deploy ${name} ${env} --sha ${sha}${reviewed.includes(name) ? ' --config-reviewed' : ''}${SERVICES[name].localBuild ? ' --bundle bundle' : ''}`
      say(`${name}: ${now.sha.slice(0, 7) || 'unknown'} -> ${sha.slice(0, 7)}`)
    } catch (error) { problems.push(error.message.replace('pass --config-reviewed', 'name it in the field for changed configuration')) }
  }
  for (const name of left) {
    const users = ticked.filter(user => !current.includes(user) && NEEDS[user].includes(name)).join(', ')
    if (!users) continue
    try {
      const { now, wanted } = await state(name)
      if (same(now.sha, wanted)) continue
      const text = `${name} is not checked, but ${users} needs it and ${place} runs ${now.sha.slice(0, 7) || 'an unknown commit'} instead of ${wanted.slice(0, 7) || 'a known one'}.`
      if (skipOrder === true) say(`Warning: ${text}`)
      else problems.push(`${text} Check ${name} too, or check "Deploy without them".`)
    } catch (error) { problems.push(error.message) }
  }
  if (problems.length) {
    say(`Nothing was deployed. Fix this first:\n\n${problems.map(p => `- ${p}`).join('\n')}`)
    fail(problems.join(' '))
  }
  set('commands', JSON.stringify(commands))
}

// blasto.dev is published by the workflow of its own repository, which tests it, publishes it and compares the live pages.
async function publish() {
  const { workflow_run_id: id, html_url: url } = ghJson('repos/blastoinc/website/actions/workflows/deploy.yml/dispatches',
    '-X', 'POST', '-f', 'ref=main', '-F', 'inputs[deploy]=true', '-F', 'return_run_details=true')
  console.log(`website: started ${url}`)
  for (let attempt = 1; attempt <= 100; attempt++) {
    await delay(15000)
    const run = ghJson(`repos/blastoinc/website/actions/runs/${id}`)
    if (run.status !== 'completed') continue
    if (run.conclusion !== 'success') fail(`website: ${run.conclusion}. See ${url}`)
    return console.log(`website: published ${run.head_sha.slice(0, 7)}`)
  }
  fail(`website: still running. See ${url}`)
}

async function status(names) {
  for (const name of names) {
    const s = service(name), main = mainSha(name)
    const [dev, prod] = await Promise.all([live(s.dev), live(s.prod)])
    const show = v => `${v.sha.slice(0, 7) || 'unknown'} ${same(v.sha, main) ? 'current' : 'BEHIND'}`
    console.log(`${name.padEnd(15)} main ${main.slice(0, 7)}  dev ${show(dev)}  prod ${show(prod)}`)
  }
}

async function deploy(name, env, flags) {
  const s = service(name)
  const worker = s[env]
  const sha = flags.sha || mainSha(name)
  if (!/^[0-9a-f]{40}$/.test(sha)) fail('Pass the full commit hash.')
  const before = await live(worker)
  if (same(before.sha, sha) && !flags.force) return console.log(`${name} ${env}: already on ${sha.slice(0, 7)}, nothing to do.`)
  if (env === 'prod' && !same((await live(s.dev)).sha, sha)) fail(`Release ${name} ${sha.slice(0, 7)} to dev before prod.`)

  let bundle
  if (s.localBuild) {
    bundle = { files: flags.bundle || fail(`${name} has no CI bundle. Build it as described in SKILL.md and pass --bundle DIR.`) }
  }
  requireNoHyperdrive(worker, before)
  // A cloud session may not have GitHub access to a locally built repository. SKILL.md covers its checks.
  if (!s.localBuild || process.env.GITHUB_ACTIONS) {
    requireGreen(name, sha)
    if (!flags['config-reviewed']) requireNoConfigChange(name, before.sha, sha)
  }
  bundle ||= ciBundle(name, sha)
  try {
    const files = walk(bundle.files)
    const isAsset = f => f.includes('/dist/')
    const modules = files.filter(f => !isAsset(f) && MODULES[extname(f)])
    const mains = modules.filter(f => f.endsWith('.js'))
    if (mains.length !== 1) fail(`Expected one script in the bundle, found ${mains.length}.`)
    if (files.some(f => /\.(map|ts|blasto)$/.test(f))) fail('The bundle contains source files or maps.')
    // Wrangler adds the README. Any other file would be missing from the live Worker.
    const left = files.filter(f => !modules.includes(f) && !(s.assets && isAsset(f)) && basename(f) !== 'README.md')
    if (left.length) fail(`The bundle has files that would not be uploaded: ${left.map(f => basename(f)).join(', ')}. Add their type to MODULES in release.mjs.`)

    const runtime = before.version.resources.script_runtime
    const bindings = before.version.resources.bindings
    const metadata = {
      main_module: basename(mains[0]),
      compatibility_date: runtime.compatibility_date,
      compatibility_flags: runtime.compatibility_flags || [],
      bindings: bindings.map(b => b.type === 'assets' ? { name: b.name, type: 'assets' } : { name: b.name, type: 'inherit' }),
      annotations: { 'workers/message': `Deploy blastoinc/${name} main ${sha.slice(0, 7)} (${env})`, 'workers/commit_sha': sha }
    }
    if (runtime.limits) metadata.limits = runtime.limits
    if (s.assets) {
      const toml = Buffer.from(ghJson(`repos/blastoinc/${name}/contents/web/wrangler.toml?ref=${sha}`).content, 'base64').toString('utf8')
      if (!toml.includes(`[assets]\n${s.assetsToml}\n[`)) fail('The [assets] section of web/wrangler.toml changed. Update SERVICES in release.mjs.')
      const index = files.find(f => f.endsWith('/dist/index.html')) || fail('The bundle has no web build.')
      metadata.assets = await uploadAssets(worker, index.slice(0, -'/index.html'.length), s.assets)
    } else if (bindings.some(b => b.type === 'assets')) fail(`${worker} serves assets that this script does not know about.`)

    const uploaded = await uploadVersion(worker, before.id, metadata, modules)
    // Compare settings before any traffic reaches the new version.
    const next = await cf(`/scripts/${worker}/versions/${uploaded.id}`)
    if (bindingKey(next.resources.bindings) !== bindingKey(bindings)) {
      fail(`Version ${uploaded.id} does not keep the live bindings. It was not deployed.`)
    }
    if (flags['upload-only']) return console.log(`${name} ${env}: uploaded ${uploaded.id} with matching bindings. Not deployed.`)

    const origin = hostOf(s, env)
    const healthy = await probe(origin)
    if (healthy.safe_mode) fail(`${name} ${env} is already in safe mode. Recover it before a release.`)
    if ((await live(worker)).id !== before.id) fail(`${worker} was deployed by someone else meanwhile. Start again.`)
    await switchTo(worker, uploaded.id, metadata.annotations['workers/message'])
    let after
    for (let attempt = 1; attempt <= 5; attempt++) {
      await delay(4000)
      after = await probe(origin).catch(error => ({ error: error.message }))
      if (JSON.stringify(after) === JSON.stringify(healthy)) break
    }
    if (JSON.stringify(after) !== JSON.stringify(healthy)) {
      const current = await live(worker)
      if (current.id !== uploaded.id) fail(`${name} ${env}: responses changed to ${JSON.stringify(after)}, but someone else deployed ${current.id} meanwhile. Not rolled back.`)
      await switchTo(worker, before.id, `Roll back ${name} ${env} to ${before.sha.slice(0, 7)}`)
      fail(`${name} ${env}: responses changed from ${JSON.stringify(healthy)} to ${JSON.stringify(after)}. Rolled back to ${before.id}.`)
    }
    if ((await live(worker)).id !== uploaded.id) fail(`${worker} is not serving ${uploaded.id}.`)
    console.log(`${name} ${env}: ${before.sha.slice(0, 7) || 'unknown'} -> ${sha.slice(0, 7)} ${JSON.stringify(after)}\n  undo: release.mjs rollback ${name} ${env} ${before.id}`)
  } finally {
    if (bundle.dir) rmSync(bundle.dir, { recursive: true, force: true })
  }
}

const USAGE = `release.mjs status [service...]
release.mjs plan <dev|prod>    (the deploy page, with its checkboxes as JSON in REQUEST)
release.mjs publish            (website)
release.mjs deploy <service> <dev|prod> [--sha FULL_SHA] [--config-reviewed] [--upload-only] [--force] [--bundle DIR]
release.mjs rollback <service> <dev|prod> <version-id>`

async function main([command, ...rest]) {
  const args = [], flags = {}
  while (rest.length) {
    const arg = rest.shift()
    if (['--sha', '--bundle'].includes(arg)) flags[arg.slice(2)] = rest.shift() || fail(`${arg} needs a value`)
    else if (['--config-reviewed', '--upload-only', '--force'].includes(arg)) flags[arg.slice(2)] = true
    else if (arg.startsWith('--')) fail(`Unknown option ${arg}\n${USAGE}`)
    else args.push(arg)
  }
  if (flags.bundle && !existsSync(flags.bundle)) fail(`No such folder: ${flags.bundle}`)
  if (command === 'status') return status(args.length ? args : Object.keys(SERVICES))
  if (command === 'publish') return publish()
  if (command === 'plan' && ['dev', 'prod'].includes(args[0])) return plan(args[0], JSON.parse(process.env.REQUEST || '{}'))
  const [name, env, id] = args
  if (!['deploy', 'rollback'].includes(command) || !['dev', 'prod'].includes(env)) fail(USAGE)
  if (command === 'deploy') return deploy(name, env, flags)
  await switchTo(service(name)[env], id || fail(USAGE), `Roll back ${name} ${env}`)
  console.log(`${name} ${env}: rolled back to ${id}`, await probe(hostOf(service(name), env)))
}

main(process.argv.slice(2)).catch(error => { console.error(`FAILED: ${error.message}`); process.exitCode = 1 })
