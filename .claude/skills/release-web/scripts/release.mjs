#!/usr/bin/env node
// Releases Blasto web backends from the compiled bundles that CI built and tested.
// Only code and static assets change. Bindings, variables and secrets are inherited from the live Worker.
import { isDeepStrictEqual } from 'node:util'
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

// Release order.
const SERVICES = {
  integrations: { dev: 'blastoinc-dev-integrations', prod: 'blasto-integrations', host: 'integrations' },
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
// What must be up to date first: license checks come from admin, sign-in from core, and Bots and
// Pulse hand work to Vibe. Admin also signs in through core, but goes first because core needs its licenses.
// "needs" in .github/workflows/reusable-deploy-all-repos-cloudflare.yml must match. test/release.test.js compares them.
const NEEDS = {
  admin: [], core: ['admin'], vibe: ['admin', 'core'],
  bots: ['admin', 'core', 'vibe'], pulse: ['admin', 'core', 'vibe'],
  'command-center': ['admin', 'core'], integrations: ['admin', 'core'], website: ['admin']
}
// The deploy page runs on a commit of admin, so its own runs never count as checks.
const BUTTON = /(^|\/)deploy-(dev|production|(?:all|admin-only)-(?:dev|prod)-blasto-dev)\.yml$/
// The token of a workflow in admin reads only admin and public repositories. The others need DEPLOY_GITHUB_TOKEN.
const OPEN = ['admin', 'integrations']
const RISKY = /(^|\/)(wrangler[^/]*\.(jsonc?|toml)|migrations\/.*)$/

const fail = message => { throw new Error(message) }
function gh(path, ...args) {
  const token = !OPEN.includes(path.split('/')[2]) && process.env.DEPLOY_GITHUB_TOKEN
  return execFileSync('gh', ['api', path, ...args], { maxBuffer: 1 << 28, env: token ? { ...process.env, GH_TOKEN: token } : process.env })
}
const ghJson = (...args) => JSON.parse(gh(...args).toString('utf8'))
const service = name => Object.hasOwn(SERVICES, name) ? SERVICES[name] : fail(`Unknown service "${name}". Use one of: ${Object.keys(SERVICES).join(', ')}`)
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
const mainSha = name => execFileSync('git', ['ls-remote', `https://github.com/blastoinc/${name}.git`, 'refs/heads/main'],
  { encoding: 'utf8' }).split(/\s/)[0] || fail(`Could not read main of ${name}`)

// Cloudflare can take a moment to list a version that was just uploaded.
async function readVersion(worker, id) {
  for (let attempt = 1; ; attempt++) {
    try { return await cf(`/scripts/${worker}/versions/${id}`) } catch (error) {
      if (attempt === 10 || !error.message.includes('HTTP 404')) throw error
    }
    await delay(3000)
  }
}

async function live(worker) {
  const { deployments } = await cf(`/scripts/${worker}/deployments`)
  const [current] = deployments
  if (!current) fail(`${worker} has no active deployment.`)
  if (current.versions.length !== 1 || (current.versions[0].percentage ?? 100) !== 100) fail(`${worker} is in a gradual rollout. Finish it first.`)
  const id = current.versions[0].version_id
  const version = await readVersion(worker, id)
  const notes = version.annotations || {}
  const sha = notes['workers/commit_sha'] || /main ([0-9a-f]{7,40})/.exec(notes['workers/message'] || '')?.[1] || ''
  const settings = await cf(`/scripts/${worker}/settings`)
  return { id, sha, version, deployment: current.id, tails: settings.tail_consumers || [], assets: settings.assets }

}
const same = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a))

// The latest run of every workflow on the exact commit must be finished and green. Fine-grained tokens cannot read check runs.
function requireGreen(name, sha) {
  const { workflow_runs: all, total_count: total } = ghJson(`repos/blastoinc/${name}/actions/runs?head_sha=${sha}&per_page=100`)
  if (total > all.length) fail(`${name} has more than 100 workflow runs. Review them by hand.`)
  const runs = all.filter(r => !BUTTON.test(r.path) && !all.some(other => other.path === r.path && other.id > r.id))
  const bad = runs.filter(r => r.status !== 'completed' || !['success', 'skipped', 'neutral'].includes(r.conclusion))
  if (bad.length) fail(`${name} ${sha.slice(0, 7)} is not green: ${bad.map(r => `${r.name} ${r.conclusion || r.status}`).join(', ')}`)
}

function requireNoConfigChange(name, from, to) {
  if (!from) fail(`The live ${name} Worker does not record its commit. Review it by hand, then pass --config-reviewed.`)
  const { status, files = [] } = ghJson(`repos/blastoinc/${name}/compare/${from}...${to}`)
  if (!['ahead', 'identical'].includes(status)) fail(`Live ${name} (${from}) is not an ancestor of ${to}: ${status}`)
  if (files.length >= 300) fail(`${name} changed 300 or more files. Review them by hand, then pass --config-reviewed.`)
  const risky = files.flatMap(f => [f.filename, f.previous_filename].filter(Boolean)).filter(f => RISKY.test(f))
  if (risky.length) fail(`${name} changed Worker configuration or migrations: ${risky.join(', ')}. Apply what they need, then pass --config-reviewed.`)
}

const walk = dir => readdirSync(dir, { withFileTypes: true, recursive: true })
  .filter(e => e.isFile()).map(e => join(e.parentPath, e.name))

function findBundle(name, sha) {
  const { workflow_runs: runs } = ghJson(`repos/blastoinc/${name}/actions/runs?head_sha=${sha}&per_page=100`)
  const title = name === 'admin' ? 'Build ADMIN only → bundle for DEV and PRODUCTION (no deploy)' : 'Dev stack bundle'
  const run = runs.find(r => (r.path.endsWith('/dev-bundle.yml') || (name === 'admin' && r.path.endsWith('/build-admin-only-bundle.yml'))) && r.conclusion === 'success' && r.head_branch === 'main')
  if (!run) fail(`No successful "${title}" run on main for ${name} ${sha.slice(0, 7)}. Run that workflow on main first.`)
  return ghJson(`repos/blastoinc/${name}/actions/runs/${run.id}/artifacts`).artifacts
    .find(a => a.name === 'dev-bundle' && !a.expired) || fail(`The ${name} bundle has expired. Run "${title}" on main again.`)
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

function assetManifest(root, config) {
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
  const asset = Object.keys(manifest).find(path => /\.(js|css)$/.test(path)) || fail('No built static asset.')
  return { manifest, files, out, asset }
}

async function uploadAssets(worker, { manifest, files, out }) {
  const session = await postJson(`/scripts/${worker}/assets-upload-session`, { manifest })
  if (!session.buckets?.length) out.jwt = session.jwt
  for (const bucket of session.buckets || []) {
    const form = new FormData()
    for (const hash of bucket) {
      const { bytes, type } = files.get(hash)
      form.append(hash, new Blob([bytes.toString('base64')], { type }), hash)
    }
    // Cloudflare wants the session token here. The proxy of a cloud session replaces it, which ends in HTTP 401.
    const result = await cf('/assets/upload?base64=true', { method: 'POST', body: form }, session.jwt).catch(error => {
      if (!error.message.includes('HTTP 401')) throw error
      fail(`Cloudflare refused the static files of ${worker}. A cloud session cannot upload them because its proxy replaces the upload token. Nothing was deployed. Use the deploy workflow. See docs/DEPLOY.md.`)
    })
    if (result?.jwt) out.jwt = result.jwt
  }
  if (!out.jwt) fail('Missing asset completion token.')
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
  const body = { ...rest, annotations,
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

const migrationTag = version => version.resources.script_runtime.migration_tag

function compareVersions(before, next) {
  const bindings = v => [...v.resources.bindings].sort((a, b) => a.name.localeCompare(b.name))
  if (!isDeepStrictEqual(bindings(before), bindings(next))) fail('Version does not keep the live bindings.')
  // Cloudflare can leave out the migration tag until a version is live. cutover checks it then.
  const runtime = ({ resources: { script_runtime: r } }) =>
    [r.compatibility_date, r.compatibility_flags || [], r.limits, r.migration_tag ?? migrationTag(before)]
  if (!isDeepStrictEqual(runtime(before), runtime(next))) fail('Version changes compatibility, limits or migrations.')
}

async function probe(name, env, asset) {
  const origin = name === 'website' ? 'https://blasto.dev' : hostOf(service(name), env)
  const core = hostOf(SERVICES.core, env)
  const paths = {
    core: ['/', '/.well-known/openid-configuration'],
    integrations: ['/health'], website: ['/', '/api/greeting'],
    'command-center': ['/', '/api/health', ...(asset ? [asset] : [])],
    vibe: ['/', '/api/health']
  }[name] || ['/', '/healthz', '/api/health']
  return Promise.all(paths.map(async path => {
    const redirect = path === '/' && ['admin', 'bots', 'pulse', 'vibe'].includes(name)
    const response = await fetch(origin + path,
      { redirect: 'manual', signal: AbortSignal.timeout(20000) })
    let valid = response.status === (redirect ? 302 : 200)
    if (redirect) {
      const location = new URL(response.headers.get('location'), origin)
      valid &&= location.origin === core && location.pathname === '/authorize'
    }
    if (path === '/api/health' || path === '/health') {
      const data = await response.json().catch(() => null)
      valid &&= data?.safe_mode !== true
      if (['admin', 'vibe', 'integrations'].includes(name)) valid &&= data?.ok === true
      if (name === 'admin') valid &&= data?.safe_mode === false
      if (name === 'integrations') valid &&= data?.service === 'blasto-integrations'
    } else await response.body?.cancel()
    return { path, status: response.status, valid }
  }))
}

async function verifyHealth(name, env, result, asset) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    if (attempt > 1) await delay(4000)
    const checks = await probe(name, env, asset).catch(() => [])
    result.http = checks.map(c => `${c.path} ${c.status}${c.valid ? '' : ' failed'}`).join(', ') || 'request failed'
    if (checks.length && checks.every(c => c.valid)) return
  }
  fail(`${name} failed health checks: ${result.http}`)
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

function resolveSha(name, ref) {
  if (!ref || ref.startsWith('-') || /[\s?#\\]/.test(ref) || ref.includes('..')) fail('Invalid ref.')
  const { sha } = ghJson(`repos/blastoinc/${name}/commits/${encodeURIComponent(ref)}`)
  if (!/^[0-9a-f]{40}$/.test(sha)) fail(`Invalid ref for ${name}.`)
  return sha
}

function selected(request) {
  const boxes = Object.keys(NEEDS).filter(name => request[name] === true)
  if ('services' in request) fail('Choose repositories using the checkboxes.')
  if (!boxes.length) fail('Nothing is checked. Select at least one repository.')
  return boxes
}

function checkPromotion(name, sha, dev) {
  if (!same(dev.sha, sha)) fail(`Release ${name} ${sha} to dev before prod.`)
  const comparison = ghJson(`repos/blastoinc/${name}/compare/${sha}...main`)
  if (!['ahead', 'identical'].includes(comparison.status)) fail(`${name} ${sha} is not on main.`)
}

async function plan(env, request) {
  const { reviewed = '', skip_order, version_id: undo, ref = 'main' } = request
  const names = selected(request)
  const web = names.includes('website')
  const targets = names.filter(n => n !== 'website' || env === 'prod')
  const left = [...new Set(targets.flatMap(n => NEEDS[n]))].filter(n => !targets.includes(n))
  if (process.env.GITHUB_ACTIONS) {
    if (process.env.GITHUB_REF !== 'refs/heads/main') fail('Choose the main branch.')
    if (!process.env.CLOUDFLARE_API_TOKEN) fail('Add repository secret CLOUDFLARE_API_TOKEN.')
    if (!process.env.DEPLOY_GITHUB_TOKEN && [...targets, ...left].some(n => !OPEN.includes(n))) fail('Add repository secret DEPLOY_GITHUB_TOKEN.')
  }
  if (!['main', 'dev-current'].includes(ref) && names.length !== 1) fail('Custom refs require one service.')
  if (web && ref !== 'main' && !(env === 'prod' && ref === 'dev-current')) fail('Website requires main.')
  if (web && env === 'dev') console.log('::notice title=Website::The website has no dev site. Use Deploy ALL or selected repos → PRODUCTION (blasto.dev).')
  if (undo && (web || names.length !== 1)) fail('To undo, check only the backend of that version.')
  if (undo && !/^[0-9a-f-]{36}$/.test(undo)) fail('Input is not a version ID.')
  const approved = reviewed.split(/[\s,]+/).filter(Boolean)
  for (const n of approved) if (!targets.includes(n) || n === 'website') fail(`Reviewed configuration not checked: ${n}`)
  const commands = {}, matrix = [], problems = []
  for (const name of targets) {
    try {
      const website = name === 'website'
      const worker = website ? 'blasto-dev' : service(name)[env]
      const now = await live(worker)
      let sha
      if (undo) {
        const version = await cf(`/scripts/${worker}/versions/${undo}`)
        sha = version.annotations?.['workers/commit_sha'] || ''
      } else {
        const dev = !website && env === 'prod' ? await live(service(name).dev) : now
        sha = resolveSha(name, website ? 'main' : ref === 'dev-current' ? dev.sha : ref)
        if (!website && env === 'prod') checkPromotion(name, sha, dev)
        requireGreen(name, sha)
        if (!website) {
          requireNoHyperdrive(worker, now)
          if (!same(now.sha, sha) && !approved.includes(name)) requireNoConfigChange(name, now.sha, sha)
        }
        matrix.push({ service: name, sha, public: OPEN.includes(name) })
      }
      commands[name] = { sha, previous: now.id, reviewed: approved.includes(name), unchanged: same(now.sha, sha),
        url: website ? 'https://blasto.dev' : hostOf(service(name), env) }
      console.log(`${name} → ${worker}: ${now.sha || now.id} → ${undo || sha}`)
    } catch (error) { problems.push(error.message) }
  }
  for (const name of undo ? [] : left) {
    const users = targets.filter(n => !commands[n]?.unchanged && NEEDS[n].includes(name)).join(', ')
    if (!users) continue
    try {
      const s = service(name), now = await live(s[env])
      const wanted = env === 'dev' ? resolveSha(name, 'main') : (await live(s.dev)).sha
      if (same(now.sha, wanted)) continue
      const message = `${name} is not checked, but ${users} needs it and ${env} runs ${now.sha.slice(0, 7)} instead of ${wanted.slice(0, 7)}.`
      if (skip_order === true) console.log('Warning: ' + message)
      else problems.push(message)
    } catch (error) { problems.push(error.message) }
  }
  if (problems.length) fail(problems.join(' '))
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT,
    `commands=${JSON.stringify(commands)}\nmatrix=${JSON.stringify(matrix)}\n`)
}

// blasto.dev is published by the workflow of its own repository, which tests it, publishes it and compares the live pages.
async function publish(sha, result) {
  if (resolveSha('website', 'main') !== sha) fail('Website main moved since planning.')

  const { workflow_run_id: id, html_url: url } = ghJson('repos/blastoinc/website/actions/workflows/deploy.yml/dispatches',
    '-X', 'POST', '-f', 'ref=main', '-F', 'inputs[deploy]=true', '-F', 'return_run_details=true')
  result.run = url
  console.log(`website: started ${url}`)
  for (let attempt = 1; attempt <= 100; attempt++) {
    await delay(15000)
    const run = ghJson(`repos/blastoinc/website/actions/runs/${id}`)
    if (run.head_sha !== sha) fail(`Website SHA mismatch. Expected ${sha}, got ${run.head_sha}. See ${url}`)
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

function validate(s, root) {
  const files = walk(root)
  const modules = files.filter(f => !relative(root, f).includes('/') && Object.hasOwn(MODULES, extname(f)))
  const mains = modules.filter(f => f.endsWith('.js'))
  if (mains.length !== 1) fail(`Expected one script in the bundle, found ${mains.length}.`)
  const unknown = files.filter(f => !modules.includes(f) && relative(root, f) !== 'README.md' &&
    !(s.assets && relative(root, f).startsWith('dist/')))
  if (unknown.length) fail(`Files that would not be uploaded: ${unknown.map(f => basename(f)).join(', ')}`)
  const assets = s.assets && assetManifest(join(root, 'dist'), s.assets)
  return { modules, main: basename(mains[0]), assets }
}

async function verifyMigrationTag(worker, id, tag) {
  for (let attempt = 1; attempt <= 5; attempt++) {
    if (attempt > 1) await delay(3000)
    const now = await live(worker)
    if (now.id !== id || migrationTag(now.version) === tag) return
  }
  fail(`${worker} does not have the migration tag ${tag}.`)
}

async function cutover(name, env, before, id, message, result, asset, tag) {
  const worker = service(name)[env]
  const baseline = await probe(name, env)
  result.http = baseline.map(c => `${c.path} ${c.status}`).join(', ')
  if (baseline.some(c => !c.valid)) fail(`${name} failed baseline checks.`)
  const active = await live(worker)
  if (active.id !== before.id || active.deployment !== before.deployment || !isDeepStrictEqual(active.tails, before.tails))
    fail(`${worker} changed during deployment.`)
  result.next = id
  await switchTo(worker, id, message)
  try {
    await verifyHealth(name, env, result, asset)
    if (tag) await verifyMigrationTag(worker, id, tag)
    const after = await live(worker)
    if (after.id !== id || !isDeepStrictEqual(before.tails, after.tails)) fail('Active version or tail consumers changed.')
  } catch (error) {
    if ((await live(worker)).id === id) {
      await switchTo(worker, before.id, `Restore ${name} ${before.id}`)
      result.result = 'rolled back'
      fail(`${error.message} Rolled back to ${before.id}.`)
    }
    throw error
  }
  result.result = 'deployed'
  console.log(`${worker} now serves ${id}. Previous version ${before.id}.`)
}

async function deploy(name, env, flags, result = {}) {
  const s = service(name), worker = s[env], sha = flags.sha || mainSha(name)
  if (!/^[0-9a-f]{40}$/.test(sha)) fail('Pass the full commit hash.')
  const before = await live(worker)
  if (flags.previous && flags.previous !== before.id) fail('Live version changed since planning.')
  if (env === 'prod') checkPromotion(name, sha, await live(s.dev))
  requireNoHyperdrive(worker, before)
  requireGreen(name, sha)
  const unchanged = same(before.sha, sha) && !flags.force
  if (!unchanged && !flags['config-reviewed']) requireNoConfigChange(name, before.sha, sha)
  const bundle = flags.bundle ? { files: flags.bundle } : ciBundle(name, sha)
  try {
    const { modules, main, assets } = validate(s, bundle.files)
    const { script_runtime: runtime, bindings } = before.version.resources
    const metadata = {
      main_module: main, compatibility_date: runtime.compatibility_date,
      compatibility_flags: runtime.compatibility_flags || [],
      bindings: bindings.map(b => ({ name: b.name, type: b.type === 'assets' ? 'assets' : 'inherit' })),
      annotations: { 'workers/message': `Deploy blastoinc/${name} ${sha} (${env})`, 'workers/commit_sha': sha }
    }
    if (runtime.limits) metadata.limits = runtime.limits
    if (assets) {
      const toml = Buffer.from(ghJson(`repos/blastoinc/${name}/contents/web/wrangler.toml?ref=${sha}`).content, 'base64').toString()
      if (!toml.includes(`[assets]\n${s.assetsToml}\n[`)) fail('Command Center assets configuration changed.')
      if (!bindings.some(b => b.type === 'assets' && b.name === 'ASSETS')) fail('Missing ASSETS binding.')
      const config = before.assets?.config
      if (config?.run_worker_first && !isDeepStrictEqual(config.run_worker_first, s.assets.run_worker_first))
        fail('Live asset routing differs from the build.')
      if (config) assets.out.config = { ...config, ...assets.out.config }
    } else if (bindings.some(b => b.type === 'assets')) fail('Unexpected assets binding.')
    if (unchanged) {
      await verifyHealth(name, env, result, assets?.asset)
      result.next = before.id
      result.result = 'unchanged'
      return
    }
    if (flags.dry) { result.result = 'dry run'; return }
    if (assets) metadata.assets = await uploadAssets(worker, assets)
    const uploaded = await uploadVersion(worker, before.id, metadata, modules)
    const next = await readVersion(worker, uploaded.id)
    compareVersions(before.version, next)
    if (flags['upload-only']) return console.log(`Verified version ${uploaded.id}`)
    await cutover(name, env, before, uploaded.id, metadata.annotations['workers/message'], result, assets?.asset,
      migrationTag(before.version))
  } finally {
    if (bundle.dir) rmSync(bundle.dir, { recursive: true, force: true })
  }
}

async function rollback(name, env, id, result, dry = false) {
  if (!/^[0-9a-f-]{36}$/.test(id)) fail('Invalid version ID.')
  const worker = service(name)[env], before = await live(worker)
  if (result.previous && result.previous !== before.id) fail('Live version changed since planning.')
  await cf(`/scripts/${worker}/versions/${id}`)
  if (dry) { result.result = 'dry run'; return }
  await cutover(name, env, before, id, `Roll back ${name} ${env}`, result)
  result.result = 'rolled back'
}

async function apply(env) {
  const name = process.env.GITHUB_JOB
  if (process.env.GITHUB_REF !== 'refs/heads/main') fail('Choose the main branch.')
  const { dry_run, version_id } = JSON.parse(process.env.REQUEST)
  const item = JSON.parse(process.env.COMMANDS)[name]
  const dry = dry_run !== false
  const result = { ...item, result: 'failed' }
  try {
    if (version_id) return await rollback(name, env, version_id, result, dry)
    if (name !== 'website') return await deploy(name, env, {
      ...item, 'config-reviewed': item.reviewed, bundle: 'bundle', dry
    }, result)
    const before = await live('blasto-dev')
    if (before.id !== item.previous) fail('Website changed since planning.')
    if (dry) { result.result = 'dry run'; return }
    requireGreen('website', item.sha)
    await publish(item.sha, result)
    const after = await live('blasto-dev')
    result.next = after.id
    compareVersions(before.version, after.version)
    if (!isDeepStrictEqual(before.tails, after.tails)) fail('Website tail consumers changed.')
    await verifyHealth(name, env, result)
    result.result = 'deployed'
  } finally {
    writeFileSync('result.json', JSON.stringify(result))
  }
}

function report(env) {
  const jobs = JSON.parse(process.env.RESULTS)
  const plans = JSON.parse(jobs.plan.outputs?.commands || '{}')
  const lines = ['| Repo | Environment | Commit SHA | Worker | Previous version | New version | HTTP checks | Result |',
    '|---|---|---|---|---|---|---|---|']
  let names
  try { names = selected(JSON.parse(process.env.REQUEST)) } catch { names = [] }
  if (!names.length) lines.push('| Invalid selection | | | | | | | failed |')
  for (const name of names) {
    const path = `results/result-${name}/result.json`
    const item = existsSync(path) ? JSON.parse(readFileSync(path)) : { ...plans[name] }
    if (existsSync(`results/result-${name}/build-result.json`)) item.result = 'failed'
    const skipped = name === 'website' && env === 'dev'
    const worker = skipped ? '' : name === 'website' ? 'blasto-dev' : service(name)[env]
    const state = skipped ? 'skipped' : item.result ||
      (jobs[name].result === 'failure' || jobs.plan.result === 'failure' ? 'failed' : 'held back')
    const repo = item.run ? `[${name}](${item.run})` : name
    const row = [repo, env, item.sha, worker, item.previous, item.next, item.http, state]
    lines.push('| ' + row.map(value => value || '–').join(' | ') + ' |')
  }
  if (jobs.build.result === 'failure') lines.push('', 'Build failed. All releases were held back.')
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
}

const USAGE = `release.mjs status [service...]
release.mjs plan <dev|prod>    (inputs as JSON in REQUEST)
release.mjs apply|report <dev|prod>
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
  if (command === 'validate') return validate(service(args[0]), args[1])
  if (command === 'apply') return apply(args[0])
  if (command === 'report') return report(args[0])
  if (command === 'plan' && ['dev', 'prod'].includes(args[0])) return plan(args[0], JSON.parse(process.env.REQUEST || '{}'))
  const [name, env, id] = args
  if (!['deploy', 'rollback'].includes(command) || !['dev', 'prod'].includes(env)) fail(USAGE)
  if (command === 'deploy') return deploy(name, env, flags)
  return rollback(name, env, id, {})
}

main(process.argv.slice(2)).catch(error => { console.error(`FAILED: ${error.message}`); process.exitCode = 1 })
