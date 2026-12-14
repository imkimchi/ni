import assert from 'node:assert/strict'
import {symlinkSync, mkdirSync} from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {scan} from '../../dist/core.js'
import {fixture, run} from '../helpers.mjs'

const summary = r => r.issues.map(i => `${i.code} ${i.manifest} ${i.package} ${i.section}`)

test('single package: one issue per external package with exact locations', () => {
  const dir = fixture({
    'package.json': {name: 'single', dependencies: {declared: '1.0.0'}, devDependencies: {'dev-declared': '1'}, peerDependencies: {peer: '1'}, optionalDependencies: {opt: '1'}},
    'src/index.js': [
      `import a from "lodash/fp"`,
      `const b = require('lodash')`,
      `export {c} from 'chalk'`,
      `// import d from 'commented-out'`,
      `import 'declared/sub'`,
      `import 'dev-declared'; import 'peer'; import 'opt'`,
      `import './local.js'`,
      `import 'single/self'`,
    ].join('\n'),
    'src/local.js': 'export default 1\n',
  })
  const r = scan({dir})
  assert.deepEqual(r.errors, [])
  assert.deepEqual(summary(r), ['UNDECLARED package.json chalk dependencies', 'UNDECLARED package.json lodash dependencies'])
  assert.deepEqual(r.issues[1].references, [
    {file: 'src/index.js', line: 1, column: 15, specifier: 'lodash/fp'},
    {file: 'src/index.js', line: 2, column: 19, specifier: 'lodash'},
  ])
})

test('TypeScript: paths aliases, builtins and type-only imports', () => {
  const dir = fixture({
    'package.json': {name: 'ts-app', devDependencies: {'@types/node': '1'}, dependencies: {'@ghost/declared': '1'}},
    'tsconfig.base.json': '{\n  // comments are allowed\n  "compilerOptions": {"baseUrl": ".", "paths": {"@/*": ["src/*"], "~lib": ["src/lib/index.ts"], "@ghost/*": ["src/ghost/*"]}}\n}\n',
    'tsconfig.json': {extends: './tsconfig.base.json'},
    'src/lib/index.ts': 'export const x = 1\n',
    'src/components/Button.tsx': `import {x} from '~lib'\nimport type {FC} from 'react'\nexport const B: FC = () => <b>{x}</b>\n`,
    'src/main.ts': [
      `import B from '@/components/Button'`,
      `import fs from 'node:fs'`,
      `import {readFile} from 'fs/promises'`,
      `import g from '@ghost/thing'`,
      `import type {Z} from 'zod'`,
      `import {z} from 'zod'`,
      `import utils from 'src/lib'`,
    ].join('\n'),
    'src/main.test.ts': `import {it} from 'vitest'\n`,
    'src/declared.ts': `import '@ghost/declared'\n`,
  })
  const r = scan({dir})
  assert.deepEqual(r.errors, [])
  assert.deepEqual(summary(r), [
    'ALIAS_UNRESOLVED package.json @ghost/thing null',
    'UNDECLARED package.json react devDependencies',
    'UNDECLARED package.json vitest devDependencies',
    'UNDECLARED package.json zod dependencies',
  ])
  assert.deepEqual(r.issues.find(i => i.package === 'zod').references.length, 2)
})

test('external tsconfig extends is a warning, a broken tsconfig is an error', () => {
  const ok = fixture({'package.json': {name: 'a'}, 'tsconfig.json': {extends: '@tsconfig/node22/tsconfig.json'}, 'a.ts': 'export {}\n'})
  const r1 = scan({dir: ok})
  assert.deepEqual(r1.errors, [])
  assert.ok(r1.warnings.some(w => w.code === 'TSCONFIG_EXTENDS_EXTERNAL'))
  const bad = fixture({'package.json': {name: 'a'}, 'tsconfig.json': '{"compilerOptions": {', 'a.ts': 'export {}\n'})
  const r2 = scan({dir: bad})
  assert.equal(r2.errors[0].code, 'CONFIG_PARSE_ERROR')
  const missing = fixture({'package.json': {name: 'a'}, 'tsconfig.json': {extends: './nope.json'}})
  assert.equal(scan({dir: missing}).errors[0].code, 'CONFIG_PARSE_ERROR')
})

function workspace() {
  return fixture({
    'package.json': {name: 'root', private: true, workspaces: ['packages/*', 'apps/*'], dependencies: {'date-fns': '4.1.0', react: '19.0.0'}, devDependencies: {vitest: '3.0.0'}},
    'package-lock.json': {lockfileVersion: 3},
    'scripts/build.js': `require('react')\n`,
    'apps/web/package.json': {name: 'web', dependencies: {react: '19.0.0'}},
    'apps/web/src/cart.ts': `import {format} from 'date-fns/format'\nimport {ui} from '@acme/ui'\nimport React from 'react'\n`,
    'apps/web/src/cart.test.ts': `import {it} from 'vitest'\n`,
    'packages/ui/package.json': {name: '@acme/ui', version: '1.0.0'},
    'packages/ui/index.js': `module.exports = require('clsx')\n`,
    'fixtures/other/package.json': {name: 'not-a-member'},
    'fixtures/other/x.js': `require('should-not-count')\n`,
  })
}

test('workspace root: only the child is blamed, local packages are never external', () => {
  const dir = workspace()
  const r = scan({dir})
  assert.deepEqual(r.errors, [])
  assert.equal(r.manager.name, 'npm')
  assert.deepEqual(summary(r), [
    'LOCAL_UNDECLARED apps/web/package.json @acme/ui dependencies',
    'UNDECLARED apps/web/package.json date-fns dependencies',
    'UNDECLARED packages/ui/package.json clsx dependencies',
  ])
  const local = r.issues[0]
  assert.equal(local.registry, 'skipped')
  assert.match(r.issues[1].reason, /workspace root/)
  assert.deepEqual(r.warnings.map(w => w.code), ['ROOT_DEV_DECLARATION', 'NESTED_PACKAGE_SKIPPED'])
  assert.equal(r.warnings[0].file, 'apps/web/src/cart.test.ts')
})

test('workspace member: only that member, workspace info used for local names and manager', () => {
  const dir = workspace()
  const r = scan({dir: path.join(dir, 'apps/web')})
  assert.deepEqual(r.errors, [])
  assert.equal(r.manager.name, 'npm')
  assert.deepEqual(summary(r), ['LOCAL_UNDECLARED package.json @acme/ui dependencies', 'UNDECLARED package.json date-fns dependencies'])
  assert.equal(r.issues[1].references[0].file, 'src/cart.ts')
})

test('pnpm-workspace.yaml defines members', () => {
  const dir = fixture({
    'package.json': {name: 'root', private: true, dependencies: {'date-fns': '1'}},
    'pnpm-workspace.yaml': "packages:\n  - 'apps/*'\n  - '!apps/ignored'\n",
    'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
    'apps/web/package.json': {name: 'web'},
    'apps/web/src/cart.ts': `import {format} from "date-fns/format"\n`,
    'apps/ignored/package.json': {name: 'ignored'},
    'apps/ignored/a.js': `require('x')\n`,
  })
  const r = scan({dir})
  assert.equal(r.manager.name, 'pnpm')
  assert.deepEqual(summary(r), ['UNDECLARED apps/web/package.json date-fns dependencies'])
  assert.deepEqual(r.issues[0].references, [{file: 'apps/web/src/cart.ts', line: 1, column: 22, specifier: 'date-fns/format'}])
})

test('invalid pnpm-workspace.yaml is an error', () => {
  const dir = fixture({'package.json': {name: 'r'}, 'pnpm-workspace.yaml': 'packages: [\n'})
  assert.equal(scan({dir}).errors[0].code, 'WORKSPACE_CONFIG_ERROR')
})

test('duplicate workspace names and broken sources exit 2 with locations', async () => {
  const dir = fixture({
    'package.json': {name: 'root', workspaces: ['p/*']},
    'p/a/package.json': {name: 'same'},
    'p/b/package.json': {name: 'same'},
    'p/a/broken.ts': 'export const = 1\n',
  })
  const r = await run(['check', dir, '--json'])
  assert.equal(r.code, 2)
  const codes = r.json().errors.map(e => e.code)
  assert.deepEqual(codes.sort(), ['DUPLICATE_WORKSPACE_NAME', 'SOURCE_PARSE_ERROR'])
  const parse = r.json().errors.find(e => e.code === 'SOURCE_PARSE_ERROR')
  assert.equal(parse.file, 'p/a/broken.ts')
  assert.equal(parse.line, 1)
})

test('generated declarations, ignored folders and symlinks are skipped', () => {
  const dir = fixture({
    'package.json': {name: 'a'},
    'types.d.ts': `import 'in-dts'\n`,
    'dist/x.js': `require('in-dist')\n`,
    'node_modules/m/index.js': `require('in-node-modules')\n`,
    'coverage/c.js': `require('in-coverage')\n`,
    '.next/n.js': `require('in-next')\n`,
    'outside/real.js': `require('via-symlink')\n`,
  })
  mkdirSync(path.join(dir, 'src'))
  symlinkSync(path.join(dir, 'outside/real.js'), path.join(dir, 'src/link.js'))
  symlinkSync(path.join(dir, 'outside'), path.join(dir, 'linkdir'))
  const r = scan({dir})
  assert.deepEqual(summary(r), ['UNDECLARED package.json via-symlink dependencies'])
  assert.equal(r.issues[0].references.length, 1)
  assert.equal(r.issues[0].references[0].file, 'outside/real.js')
  assert.ok(r.warnings.some(w => w.code === 'SYMLINK_SKIPPED' && w.file === 'src/link.js'))
})

test('runtime use wins over dev-only use', () => {
  const dir = fixture({'package.json': {name: 'a'}, 'src/a.test.js': `require('both')\n`, 'src/a.js': `require('both')\n`, 'src/b.test.js': `require('only-test')\n`})
  const r = scan({dir})
  assert.deepEqual(summary(r), ['UNDECLARED package.json both dependencies', 'UNDECLARED package.json only-test devDependencies'])
})

test('consecutive scans in one process do not share state', () => {
  const a = fixture({'package.json': {name: 'a'}, 'a.js': `require('only-in-a')\n`})
  const b = fixture({'package.json': {name: 'b'}, 'b.js': `require('only-in-b')\n`})
  assert.deepEqual(scan({dir: a}).issues.map(i => i.package), ['only-in-a'])
  assert.deepEqual(scan({dir: b}).issues.map(i => i.package), ['only-in-b'])
  assert.deepEqual(scan({dir: a}).issues.map(i => i.package), ['only-in-a'])
})

test('Korean paths with spaces: JSON parses and is byte-identical over 3 runs', async () => {
  const dir = fixture({
    'package.json': {name: 'kr', workspaces: ['앱/*']},
    '앱/웹 사이트/package.json': {name: 'web'},
    '앱/웹 사이트/소스 코드/장바구니.ts': `import {format} from 'date-fns/format'\nimport x from 'zod'\n`,
    '앱/웹 사이트/소스 코드/x.js': `require(name)\n`,
  }, '한글 폴더-')
  const outs = []
  for (let i = 0; i < 3; i++) outs.push((await run(['check', dir, '--json'])).stdout)
  assert.equal(outs[0], outs[1])
  assert.equal(outs[1], outs[2])
  const j = JSON.parse(outs[0])
  assert.equal(j.issues[0].manifest, '앱/웹 사이트/package.json')
  assert.equal(j.issues[0].references[0].file, '앱/웹 사이트/소스 코드/장바구니.ts')
  assert.ok(!outs[0].includes(dir), 'no absolute paths')
  assert.ok(!/\u001b\[/.test(outs[0]), 'no colors')
})

test('offline fixture without node_modules: check makes no network calls and writes nothing', async () => {
  const dir = workspace()
  const r = await run(['check', dir, '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.fetch.calls.length, 0)
  assert.equal(r.runner.calls.length, 0)
})

test('bare names that match a local folder are not install candidates', () => {
  const dir = fixture({
    'package.json': {name: 'app', dependencies: {utils: '1'}},
    'src/components/Button.js': 'export default 1\n',
    'src/utils/x.js': 'export default 1\n',
    'src/app.js': `import B from 'components/Button'\nimport u from 'utils/x'\nimport l from 'lodash'\n`,
  })
  const r = scan({dir})
  assert.deepEqual(summary(r), ['ALIAS_UNRESOLVED package.json components/Button null', 'UNDECLARED package.json lodash dependencies'])
  assert.match(r.issues[0].reason, /src\/components\//)
})
