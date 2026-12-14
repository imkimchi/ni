import assert from 'node:assert/strict'
import test from 'node:test'
import {classifySpecifier, isDevFile, packageNameOf} from '../../dist/core.js'

test('normalizes subpaths to package names', () => {
  assert.equal(packageNameOf('lodash/fp'), 'lodash')
  assert.equal(packageNameOf('@scope/pkg/x/y'), '@scope/pkg')
  assert.equal(packageNameOf('@scope'), null)
})

test('excludes builtins, relative paths, URLs and #imports', () => {
  for (const s of ['fs', 'fs/promises', 'node:fs', 'node:test', 'path']) assert.equal(classifySpecifier(s).kind, 'builtin', s)
  for (const s of ['./a', '../b', '/abs/c', 'C:\\x']) assert.equal(classifySpecifier(s).kind, 'relative', s)
  for (const s of ['https://esm.sh/x', 'data:text/javascript,1', 'virtual:pwa', 'bun:test']) assert.equal(classifySpecifier(s).kind, 'url', s)
  assert.equal(classifySpecifier('#internal').kind, 'subpath-import')
})

test('loader syntax and invalid names are nonstandard', () => {
  assert.equal(classifySpecifier('raw-loader!./x.txt').kind, 'nonstandard')
  assert.equal(classifySpecifier('./x.svg?react').kind, 'relative')
  assert.equal(classifySpecifier('@/components/x').kind, 'nonstandard')
  assert.equal(classifySpecifier('~/x').kind, 'nonstandard')
})

test('valid and legacy package names', () => {
  assert.deepEqual(classifySpecifier('date-fns/format'), {kind: 'package', name: 'date-fns', legacyName: false})
  assert.deepEqual(classifySpecifier('@a/b/c'), {kind: 'package', name: '@a/b', legacyName: false})
  assert.deepEqual(classifySpecifier('JSONStream'), {kind: 'package', name: 'JSONStream', legacyName: true})
})

test('dev-only file patterns', () => {
  for (const f of ['src/a.test.ts', 'test/x.js', '__tests__/y.tsx', 'vite.config.ts', 'src/b.spec.mjs', 'e2e/z.ts', 'src/Button.stories.tsx']) assert.ok(isDevFile(f), f)
  for (const f of ['src/index.ts', 'src/testing-utils.ts', 'lib/config.js']) assert.ok(!isDevFile(f), f)
})
