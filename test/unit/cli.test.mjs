import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {fixture, run} from '../helpers.mjs'

const pkgVersion = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version

test('help prints usage and exits 0', async () => {
  for (const argv of [['help'], ['--help'], ['-h']]) {
    const r = await run(argv)
    assert.equal(r.code, 0)
    assert.match(r.stdout, /Usage/)
    assert.match(r.stdout, /bni fix/)
  }
})

test('version prints package version', async () => {
  const r = await run(['--version'])
  assert.equal(r.code, 0)
  assert.equal(r.stdout, `${pkgVersion}\n`)
})

test('invalid arguments exit 2, with a JSON envelope under --json', async () => {
  const r1 = await run(['check', '--bogus'])
  assert.equal(r1.code, 2)
  assert.match(r1.stderr, /bogus/)
  const r2 = await run(['check', '--bogus', '--json'])
  assert.equal(r2.code, 2)
  const j = r2.json()
  assert.equal(j.schemaVersion, 1)
  assert.equal(j.errors[0].code, 'INVALID_ARGUMENT')
  assert.equal(j.exitCode, 2)
  assert.equal((await run(['check', '--yes'])).code, 2)
  assert.equal((await run(['fix', '--verify'])).code, 2)
  assert.equal((await run(['check', 'a', 'b'])).code, 2)
  assert.equal((await run(['check', '--pm', 'deno'])).code, 2)
  assert.equal((await run(['fix', '--only', 'Bad Name'])).code, 2)
})

test('empty project is clean', async () => {
  const dir = fixture({'package.json': {name: 'empty', version: '1.0.0'}})
  const r = await run(['check', dir, '--json'])
  assert.equal(r.code, 0)
  assert.deepEqual(r.json().issues, [])
})

test('bare bni checks the current folder', async () => {
  const dir = fixture({'package.json': {name: 'a'}, 'index.js': 'require("left-pad")\n'})
  const r = await run([], {cwd: dir})
  assert.equal(r.code, 1)
  assert.match(r.stdout, /left-pad/)
})

test('broken package.json is reported with exit 2', async () => {
  const dir = fixture({'package.json': '{"name": "x",,}'})
  const r = await run(['check', dir, '--json'])
  assert.equal(r.code, 2)
  const j = r.json()
  assert.equal(j.errors[0].code, 'MANIFEST_PARSE_ERROR')
  assert.equal(j.errors[0].file, 'package.json')
})

test('missing package.json and missing folder exit 2', async () => {
  const dir = fixture({'README.md': 'hi'})
  assert.equal((await run(['check', dir])).code, 2)
  assert.equal((await run(['check', `${dir}/nope`])).code, 2)
})

test('built binary runs as a process with a shebang', () => {
  const out = execFileSync(process.execPath, ['dist/cli.js', '--version'], {encoding: 'utf8'})
  assert.equal(out.trim(), pkgVersion)
  const head = readFileSync('dist/cli.js', 'utf8').split('\n')[0]
  assert.equal(head, '#!/usr/bin/env node')
  const dir = fixture({'package.json': {name: 'p'}, 'a.js': 'import "chalk"\n'})
  const r = spawnSync(process.execPath, ['dist/cli.js', 'check', dir, '--json'], {encoding: 'utf8'})
  assert.equal(r.status, 1)
  assert.equal(JSON.parse(r.stdout).issues[0].package, 'chalk')
})
