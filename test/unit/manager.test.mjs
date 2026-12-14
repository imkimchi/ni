import assert from 'node:assert/strict'
import test from 'node:test'
import {detectManager} from '../../dist/core.js'
import {fixture} from '../helpers.mjs'

test('lockfiles identify each manager', () => {
  for (const [file, name] of [['package-lock.json', 'npm'], ['npm-shrinkwrap.json', 'npm'], ['pnpm-lock.yaml', 'pnpm'], ['yarn.lock', 'yarn'], ['bun.lock', 'bun'], ['bun.lockb', 'bun']]) {
    const dir = fixture({'package.json': {}, [file]: ''})
    assert.equal(detectManager(dir, undefined, null).name, name, file)
  }
})

test('packageManager field agrees or conflicts with lockfiles', () => {
  const dir = fixture({'package.json': {}, 'pnpm-lock.yaml': ''})
  assert.equal(detectManager(dir, 'pnpm@10.0.0', null).name, 'pnpm')
  const conflict = detectManager(dir, 'npm@10.0.0', null)
  assert.equal(conflict.name, null)
  assert.equal(conflict.problem.code, 'MANAGER_CONFLICT')
  const two = fixture({'package.json': {}, 'pnpm-lock.yaml': '', 'yarn.lock': ''})
  assert.equal(detectManager(two, undefined, null).problem.code, 'MANAGER_CONFLICT')
  assert.equal(detectManager(dir, 'deno@2', null).problem.code, 'MANAGER_UNKNOWN')
})

test('--pm only fills in missing information', () => {
  const none = fixture({'package.json': {}})
  assert.equal(detectManager(none, undefined, null).name, null)
  assert.equal(detectManager(none, undefined, 'pnpm').name, 'pnpm')
  const npm = fixture({'package.json': {}, 'package-lock.json': '{}'})
  assert.equal(detectManager(npm, undefined, 'npm').name, 'npm')
  assert.equal(detectManager(npm, undefined, 'pnpm').problem.code, 'MANAGER_CONFLICT')
})
