import assert from 'node:assert/strict'
import {readFileSync, realpathSync, writeFileSync} from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {plan, scan} from '../../dist/core.js'
import {fakeFetch, fakeRunner, fixture, jsonResponse, packument, readJsonFile, run} from '../helpers.mjs'

function pnpmDemo() {
  return fixture({
    'package.json': {name: 'root', private: true, dependencies: {'date-fns': '4.1.0'}},
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n  - packages/*\n',
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'apps/web/package.json': {name: 'web', version: '1.0.0'},
    'apps/web/src/cart.ts': `import {format} from "date-fns/format"\n`,
    'apps/web/src/cart.test.ts': `import {it} from 'vitest'\n`,
    'packages/ui/package.json': {name: '@demo/ui'},
    'packages/ui/a.js': `require('clsx')\n`,
  })
}

/** Simulates a package manager: writes the exact specs into the target manifest. */
function installer(fileFor) {
  return fakeRunner((argv, cwd) => {
    const dev = argv.includes('--save-dev')
    const specs = argv.filter(a => /^[@a-z].*@\d/.test(a))
    const file = fileFor(argv, cwd)
    const pkg = readJsonFile(file)
    const section = dev ? 'devDependencies' : 'dependencies'
    pkg[section] = {...pkg[section]}
    for (const spec of specs) {
      const at = spec.lastIndexOf('@')
      pkg[section][spec.slice(0, at)] = spec.slice(at + 1)
    }
    writeFileSync(file, `${JSON.stringify(pkg, null, 2)}\n`)
    return 0
  })
}

test('plan builds npm and pnpm argv for members and roots', () => {
  const dir = pnpmDemo()
  const r = scan({dir})
  const p = plan(r, {workspace: 'apps/web', only: ['date-fns'], versions: new Map([['date-fns', '4.1.0']])})
  assert.deepEqual(p.errors, [])
  assert.deepEqual(p.changes[0].action, {manifest: 'apps/web/package.json', manager: 'pnpm', cwd: 'apps/web', argv: ['pnpm', 'add', '--ignore-scripts', '--save-exact', 'date-fns@4.1.0'], status: 'planned'})
  const npm = fixture({'package.json': {name: 'r', workspaces: ['apps/*']}, 'package-lock.json': '{}', 'apps/web/package.json': {name: 'web'}, 'apps/web/a.test.js': `require('vitest')\n`, 'x.js': `require('lodash')\n`})
  const rn = scan({dir: npm})
  const pn = plan(rn, {workspace: 'apps/web', dev: true})
  assert.deepEqual(pn.changes[0].action.argv, ['npm', 'install', '--ignore-scripts', '--save-exact', '--save-dev', '--workspace', 'apps/web', 'vitest'])
  assert.equal(pn.changes[0].action.cwd, '.')
  const root = plan(rn, {workspace: '.'})
  assert.deepEqual(root.changes[0].action.argv, ['npm', 'install', '--ignore-scripts', '--save-exact', 'lodash'])
  const pr = plan(scan({dir: fixture({'package.json': {name: 'r'}, 'pnpm-workspace.yaml': 'packages: [a/*]\n', 'pnpm-lock.yaml': '', 'x.js': `require('lodash')\n`})}), {})
  assert.deepEqual(pr.changes[0].action.argv, ['pnpm', 'add', '--ignore-scripts', '--save-exact', '-w', 'lodash'])
})

test('yarn and bun get suggested commands only', async () => {
  for (const [lock, argv] of [['yarn.lock', ['yarn', 'add', '--exact', 'lodash']], ['bun.lock', ['bun', 'add', '--exact', 'lodash']]]) {
    const dir = fixture({'package.json': {name: 'a'}, [lock]: '', 'a.js': `require('lodash')\n`})
    const dry = await run(['fix', dir, '--dry-run', '--json'])
    assert.equal(dry.code, 1)
    assert.deepEqual(dry.json().actions[0].argv, argv)
    const real = await run(['fix', dir, '--only', 'lodash', '--yes', '--json'])
    assert.equal(real.code, 2)
    assert.equal(real.json().errors[0].code, 'MANAGER_UNSUPPORTED')
    assert.equal(real.fetch.calls.length, 0)
  }
})

test('dry-run never looks up, installs or writes, with any flags', async () => {
  const dir = pnpmDemo()
  const before = readFileSync(path.join(dir, 'apps/web/package.json'), 'utf8')
  for (const extra of [[], ['--yes'], ['--workspace', 'apps/web', '--only', 'date-fns', '--yes', '--json']]) {
    const r = await run(['fix', dir, '--dry-run', ...extra])
    assert.equal(r.code, 1)
    assert.equal(r.fetch.calls.length, 0)
    assert.equal(r.runner.calls.length, 0)
  }
  const all = (await run(['fix', dir, '--dry-run', '--json'])).json()
  assert.deepEqual(all.actions.map(a => `${a.manifest} ${a.argv.join(' ')}`), [
    'apps/web/package.json pnpm add --ignore-scripts --save-exact date-fns',
    'apps/web/package.json pnpm add --ignore-scripts --save-exact --save-dev vitest',
    'packages/ui/package.json pnpm add --ignore-scripts --save-exact clsx',
  ])
  assert.ok(all.actions.every(a => a.status === 'planned' && /version not checked/.test(a.note)))
  assert.equal(readFileSync(path.join(dir, 'apps/web/package.json'), 'utf8'), before)
})

test('writes without a terminal need --yes and --only', async () => {
  const dir = pnpmDemo()
  const a = await run(['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns', '--json'])
  assert.equal(a.code, 2)
  assert.equal(a.json().errors[0].code, 'CONFIRMATION_REQUIRED')
  const b = await run(['fix', dir, '--workspace', 'apps/web', '--yes', '--json'], {interactive: true})
  assert.equal(b.json().errors[0].code, 'CONFIRMATION_REQUIRED')
  assert.equal(a.fetch.calls.length + b.fetch.calls.length, 0)
})

test('multiple manifests require --workspace; mixed sections must be split', async () => {
  const dir = pnpmDemo()
  const r = await run(['fix', dir, '--yes', '--only', 'date-fns,clsx', '--json'])
  assert.equal(r.json().errors[0].code, 'WORKSPACE_REQUIRED')
  const m = await run(['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns,vitest', '--yes', '--json'])
  assert.equal(m.json().errors[0].code, 'MIXED_SECTIONS')
  assert.equal(m.code, 2)
})

test('--only must match the diagnosis exactly', async () => {
  const dir = pnpmDemo()
  const r = await run(['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns,lodash', '--yes', '--json'])
  assert.equal(r.code, 2)
  assert.equal(r.json().errors[0].code, 'SELECTION_MISMATCH')
  assert.equal(r.fetch.calls.length, 0)
  const local = fixture({'package.json': {name: 'r', workspaces: ['p/*']}, 'package-lock.json': '{}', 'p/a/package.json': {name: 'a'}, 'p/b/package.json': {name: 'b'}, 'p/a/x.js': `require('b')\n`})
  const l = await run(['fix', local, '--workspace', 'p/a', '--only', 'b', '--yes', '--json'])
  assert.equal(l.json().errors[0].code, 'SELECTION_MISMATCH')
})

test('approved fix: looks up only the selected name, installs exact version, re-checks; second run installs nothing', async () => {
  const dir = pnpmDemo()
  const fetch = fakeFetch(() => packument('date-fns', '4.1.0'))
  const runner = installer((argv, cwd) => path.join(cwd, 'package.json'))
  const args = ['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns', '--yes', '--json']
  const r = await run(args, {fetch, runner})
  const j = r.json()
  assert.deepEqual(j.errors, [])
  assert.deepEqual(fetch.calls, ['https://registry.npmjs.org/date-fns'])
  assert.equal(runner.calls.length, 1)
  assert.deepEqual(runner.calls[0].argv, ['pnpm', 'add', '--ignore-scripts', '--save-exact', 'date-fns@4.1.0'])
  assert.equal(runner.calls[0].cwd, realpathSync.native(path.join(dir, 'apps/web')))
  assert.equal(j.actions[0].status, 'applied')
  assert.equal(readJsonFile(path.join(dir, 'apps/web/package.json')).dependencies['date-fns'], '4.1.0')
  // Re-check covers the original scope: other issues remain.
  assert.deepEqual(j.issues.map(i => i.package), ['vitest', 'clsx'])
  assert.equal(r.code, 1)

  const again = await run(args, {fetch, runner})
  assert.equal(runner.calls.length, 1, 'no second install')
  assert.equal(again.json().actions[0].status, 'skipped')
  assert.deepEqual(again.json().errors, [])
})

test('interactive: asks for lookup consent, shows the plan, defaults to No', async () => {
  const dir = pnpmDemo()
  const fetch = fakeFetch(() => packument('date-fns', '4.1.0'))
  const runner = installer((argv, cwd) => path.join(cwd, 'package.json'))
  const before = readFileSync(path.join(dir, 'apps/web/package.json'), 'utf8')
  const declined = await run(['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns'], {interactive: true, fetch, runner, answers: ['y', '']})
  assert.equal(declined.code, 1)
  assert.equal(declined.prompts.length, 2)
  assert.match(declined.prompts[0], /registry\.npmjs\.org/)
  assert.match(declined.stderr, /date-fns@4\.1\.0/)
  assert.match(declined.stderr, /apps\/web\/package\.json/)
  assert.match(declined.stderr, /pnpm add --ignore-scripts --save-exact/)
  assert.equal(runner.calls.length, 0)
  assert.equal(readFileSync(path.join(dir, 'apps/web/package.json'), 'utf8'), before)

  const noLookup = await run(['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns'], {interactive: true, fetch: fakeFetch(() => assert.fail('no fetch')), answers: ['n']})
  assert.equal(noLookup.code, 1)

  const yes = await run(['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns'], {interactive: true, fetch, runner, answers: ['y', 'y']})
  assert.equal(runner.calls.length, 1)
  assert.equal(yes.code, 1)
})

test('registry not_found, unknown and private names are never installed', async () => {
  const cases = [
    [() => jsonResponse(404, {}), 'REGISTRY_NOT_FOUND'],
    [() => jsonResponse(500, {}), 'REGISTRY_UNKNOWN'],
    [() => jsonResponse(429, {}), 'REGISTRY_UNKNOWN'],
  ]
  for (const [handler, code] of cases) {
    const dir = pnpmDemo()
    const r = await run(['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns', '--yes', '--json'], {fetch: fakeFetch(handler)})
    assert.equal(r.code, 2)
    assert.ok(r.json().errors.some(e => e.code === code), code)
    assert.equal(r.runner.calls.length, 0)
  }
  const dir = pnpmDemo()
  writeFileSync(path.join(dir, '.npmrc'), 'registry=https://npm.internal.example/\n')
  const p = await run(['fix', dir, '--workspace', 'apps/web', '--only', 'date-fns', '--yes', '--json'])
  assert.equal(p.json().errors[0].code, 'REGISTRY_SKIPPED')
  assert.equal(p.fetch.calls.length, 0)
})

test('check --verify reports found, not_found and unknown separately', async () => {
  const dir = fixture({'package.json': {name: 'a'}, 'a.js': `require('real'); require('ghost'); require('flaky')\n`})
  const fetch = fakeFetch(url => (url.endsWith('/real') ? packument('real', '2.0.0') : url.endsWith('/ghost') ? jsonResponse(404, {}) : jsonResponse(503, {})))
  const r = await run(['check', dir, '--verify', '--json'], {fetch})
  const j = r.json()
  assert.deepEqual(j.issues.map(i => [i.package, i.registry, i.version ?? null]), [['flaky', 'unknown', null], ['ghost', 'not_found', null], ['real', 'found', '2.0.0']])
  assert.equal(r.code, 2, 'unknown is a verification failure')
  assert.equal(fetch.calls.length, 3)
  const clean = await run(['check', dir, '--json'], {fetch: fakeFetch(() => assert.fail('no fetch'))})
  assert.equal(clean.code, 1)
})

test('install failure, missing manager, Windows and changed files', async () => {
  const fetch = () => fakeFetch(() => packument('date-fns', '4.1.0'))
  const args = d => ['fix', d, '--workspace', 'apps/web', '--only', 'date-fns', '--yes', '--json']

  const failDir = pnpmDemo()
  const failing = fakeRunner((argv, cwd) => {
    writeFileSync(path.join(cwd, 'package.json'), '{"name":"web","dependencies":{"date-fns":"4.1.0"}}\n')
    return 1
  })
  const f = await run(args(failDir), {fetch: fetch(), runner: failing})
  assert.equal(f.code, 2)
  const fe = f.json().errors[0]
  assert.equal(fe.code, 'INSTALL_FAILED')
  assert.match(fe.message, /apps\/web\/package\.json/)
  assert.equal(f.json().actions[0].status, 'failed')

  const missing = await run(args(pnpmDemo()), {fetch: fetch(), runner: fakeRunner(() => ({code: null, spawnError: 'ENOENT'}))})
  assert.equal(missing.json().errors[0].code, 'MANAGER_NOT_FOUND')

  const win = await run(args(pnpmDemo()), {fetch: fetch(), platform: 'win32'})
  assert.equal(win.json().errors[0].code, 'PLATFORM_UNSUPPORTED')
  assert.equal(win.fetch.calls.length, 0)

  const noop = await run(args(pnpmDemo()), {fetch: fetch(), runner: fakeRunner(() => 0)})
  assert.equal(noop.json().errors[0].code, 'POST_INSTALL_MISMATCH')

  // A file changes after the plan is shown and before the command runs.
  const dir2 = pnpmDemo()
  const runner2 = fakeRunner(() => 0)
  let n = 0
  const {runCli} = await import('../../dist/core.js')
  let out2 = ''
  const code2 = await runCli(['fix', dir2, '--workspace', 'apps/web', '--only', 'date-fns'], {
    stdout: t => (out2 += t), stderr: () => {}, fetch: fetch(), runner: runner2, interactive: true, color: false, cwd: dir2, env: {}, home: null, platform: 'linux', registryBase: 'https://registry.npmjs.org/',
    prompt: async () => {
      n++
      if (n === 2) writeFileSync(path.join(dir2, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n# edited\n")
      return 'y'
    },
  })
  assert.equal(code2, 2)
  assert.match(out2, /TARGET_CHANGED/)
  assert.equal(runner2.calls.length, 0)
})
