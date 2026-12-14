// Real npm and pnpm installs against a local registry. Each scenario runs in a fresh temp folder.
import assert from 'node:assert/strict'
import {execFile, execFileSync} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {after, before, test} from 'node:test'
import {runCli, spawnRunner} from '../../dist/core.js'
import {fixture, writeTree} from '../helpers.mjs'
import {startRegistry} from './local-registry.mjs'

let registry
let env
const hasPnpm = (() => {
  try {
    execFileSync('pnpm', ['--version'], {stdio: 'ignore'})
    return true
  } catch {
    return false
  }
})()

before(async () => {
  registry = await startRegistry([
    {name: 'date-fns', version: '4.1.0', files: {'index.js': 'exports.format = () => "x"\n', 'format.js': 'module.exports = () => "x"\n'}},
    {name: 'left-pad', version: '1.3.0', files: {'index.js': 'module.exports = s => s\n'}},
  ])
  const home = mkdtempSync(path.join(os.tmpdir(), 'bni-home-'))
  writeFileSync(path.join(home, '.npmrc'), '')
  env = {
    PATH: process.env.PATH,
    HOME: home,
    npm_config_registry: registry.base,
    npm_config_userconfig: path.join(home, '.npmrc'),
    npm_config_cache: path.join(home, 'npm-cache'),
    npm_config_store_dir: path.join(home, 'pnpm-store'),
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
    npm_config_fetch_retries: '0',
    npm_config_fetch_timeout: '20000',
    COREPACK_ENABLE_STRICT: '0',
  }
})
after(() => registry?.close())

async function bni(argv, cwd) {
  let stdout = ''
  const calls = []
  const code = await runCli(argv, {
    stdout: t => (stdout += t),
    stderr: () => {},
    prompt: async () => '',
    fetch: globalThis.fetch,
    runner: async (a, c, e) => {
      calls.push(a)
      return spawnRunner(a, c, e)
    },
    interactive: false,
    color: false,
    cwd,
    env,
    home: env.HOME,
    platform: process.platform,
    registryBase: registry.base,
  })
  return {code, json: JSON.parse(stdout), calls}
}

function snapshot(dir, files) {
  return Object.fromEntries(files.map(f => {
    try {
      return [f, readFileSync(path.join(dir, f), 'utf8')]
    } catch {
      return [f, null]
    }
  }))
}

// Async on purpose: the local registry lives in this process and must keep answering.
async function prepare(dir, manager) {
  await promisify(execFile)(manager, ['install', '--ignore-scripts'], {cwd: dir, env, timeout: 90_000, killSignal: 'SIGKILL'})
}

async function scenario({manager, files, workspace, lockfile, untouched, target}) {
  const dir = fixture(files)
  await prepare(dir, manager)
  const watched = [target, lockfile, ...untouched]
  const before = snapshot(dir, watched)
  const args = ['fix', dir, ...(workspace ? ['--workspace', workspace] : []), '--only', 'date-fns', '--yes', '--json']
  const first = await bni(args, dir)
  assert.deepEqual(first.json.errors, [], JSON.stringify(first.json.errors))
  assert.equal(first.json.actions[0].status, 'applied')
  assert.equal(first.calls.length, 1)
  const afterFix = snapshot(dir, watched)
  assert.equal(JSON.parse(afterFix[target]).dependencies['date-fns'], '4.1.0', 'exact version in target manifest')
  assert.notEqual(afterFix[lockfile], before[lockfile], 'lockfile updated')
  assert.match(afterFix[lockfile], /date-fns/)
  for (const f of untouched) assert.equal(afterFix[f], before[f], `${f} unchanged`)
  assert.ok(!first.json.issues.some(i => i.package === 'date-fns'), 're-check is clean for date-fns')

  const second = await bni(args, dir)
  assert.equal(second.calls.length, 0, 'second run installs nothing')
  assert.equal(second.json.actions[0].status, 'skipped')
  assert.deepEqual(snapshot(dir, watched), afterFix)
  return {dir, first, second}
}

test('npm single package', {timeout: 120_000}, async () => {
  const {first} = await scenario({
    manager: 'npm',
    files: {'package.json': {name: 'single', version: '1.0.0'}, 'src/a.js': `const f = require('date-fns/format')\n`},
    lockfile: 'package-lock.json',
    target: 'package.json',
    untouched: [],
  })
  assert.equal(first.code, 0)
})

test('npm workspace member', {timeout: 120_000}, async () => {
  const {first} = await scenario({
    manager: 'npm',
    files: {
      'package.json': {name: 'root', private: true, workspaces: ['apps/*'], dependencies: {'left-pad': '1.3.0'}},
      'apps/web/package.json': {name: 'web', version: '1.0.0'},
      'apps/web/src/cart.ts': `import {format} from 'date-fns/format'\n`,
      'apps/api/package.json': {name: 'api', version: '1.0.0'},
      'apps/api/index.js': `require('left-pad')\n`,
    },
    workspace: 'apps/web',
    lockfile: 'package-lock.json',
    target: 'apps/web/package.json',
    untouched: ['package.json', 'apps/api/package.json'],
  })
  assert.deepEqual(first.json.actions[0].argv, ['npm', 'install', '--ignore-scripts', '--save-exact', '--workspace', 'apps/web', 'date-fns@4.1.0'])
  assert.deepEqual(first.json.issues.map(i => `${i.manifest} ${i.package}`), ['apps/api/package.json left-pad'])
  assert.equal(first.code, 1)
})

test('pnpm single package', {timeout: 120_000, skip: !hasPnpm && 'pnpm not installed'}, async () => {
  const {first} = await scenario({
    manager: 'pnpm',
    files: {'package.json': {name: 'single', version: '1.0.0'}, 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n", 'src/a.ts': `import format from 'date-fns/format'\n`},
    lockfile: 'pnpm-lock.yaml',
    target: 'package.json',
    untouched: [],
  })
  assert.equal(first.code, 0)
})

test('pnpm workspace member (the README demo)', {timeout: 120_000, skip: !hasPnpm && 'pnpm not installed'}, async () => {
  const {dir, first} = await scenario({
    manager: 'pnpm',
    files: {
      'package.json': {name: 'root', private: true, dependencies: {'date-fns': '4.1.0'}},
      'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
      'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
      'apps/web/package.json': {name: 'web', version: '1.0.0'},
      'apps/web/src/cart.ts': `import {format} from 'date-fns/format'\n`,
      'apps/admin/package.json': {name: 'admin', version: '1.0.0'},
    },
    workspace: 'apps/web',
    lockfile: 'pnpm-lock.yaml',
    target: 'apps/web/package.json',
    untouched: ['package.json', 'apps/admin/package.json'],
  })
  assert.deepEqual(first.json.actions[0].argv, ['pnpm', 'add', '--ignore-scripts', '--save-exact', 'date-fns@4.1.0'])
  assert.equal(first.json.actions[0].cwd, 'apps/web')
  assert.equal(first.code, 0)
  void dir
})

test('partial failure: unknown version is not installed and nothing is written', {timeout: 60_000}, async () => {
  const dir = fixture({'package.json': {name: 's', version: '1.0.0'}, 'a.js': `require('missing-on-registry')\n`})
  await prepare(dir, 'npm')
  const before = snapshot(dir, ['package.json', 'package-lock.json'])
  const r = await bni(['fix', dir, '--only', 'missing-on-registry', '--yes', '--json'], dir)
  assert.equal(r.code, 2)
  assert.equal(r.json.errors[0].code, 'REGISTRY_NOT_FOUND')
  assert.equal(r.calls.length, 0)
  assert.deepEqual(snapshot(dir, ['package.json', 'package-lock.json']), before)
  writeTree(dir, {})
})
