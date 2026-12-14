import assert from 'node:assert/strict'
import test from 'node:test'
import {PUBLIC_REGISTRY, lookupMany, lookupOne, readRegistryConfig, skipReason} from '../../dist/core.js'
import {fakeFetch, fixture, jsonResponse, packument} from '../helpers.mjs'

const base = PUBLIC_REGISTRY

test('200 with a valid name and latest is found', async () => {
  const f = fakeFetch(() => packument('date-fns', '4.1.0'))
  assert.deepEqual(await lookupOne(f, base, 'date-fns'), {status: 'found', version: '4.1.0'})
  assert.equal(f.calls[0], 'https://registry.npmjs.org/date-fns')
  const s = fakeFetch(() => packument('@scope/x', '1.0.0'))
  await lookupOne(s, base, '@scope/x')
  assert.equal(s.calls[0], 'https://registry.npmjs.org/@scope%2fx')
})

test('404 is not_found; auth, 429, 5xx, timeout and bad bodies are unknown', async () => {
  assert.equal((await lookupOne(fakeFetch(() => jsonResponse(404, {})), base, 'x')).status, 'not_found')
  for (const status of [401, 403, 429, 500, 503]) {
    assert.equal((await lookupOne(fakeFetch(() => jsonResponse(status, {})), base, 'x')).status, 'unknown', String(status))
  }
  const slow = (url, init) => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
  const t = await lookupOne(slow, base, 'x', 50)
  assert.equal(t.status, 'unknown')
  assert.match(t.reason, /timed out/)
  assert.equal((await lookupOne(fakeFetch(() => jsonResponse(200, {name: 'other', 'dist-tags': {latest: '1.0.0'}, versions: {'1.0.0': {}}})), base, 'x')).status, 'unknown')
  assert.equal((await lookupOne(fakeFetch(() => jsonResponse(200, {name: 'x', 'dist-tags': {latest: 'garbage'}, versions: {}})), base, 'x')).status, 'unknown')
  assert.equal((await lookupOne(fakeFetch(() => {
    throw new TypeError('fetch failed')
  }), base, 'x')).status, 'unknown')
})

test('one request per name, at most 4 at once', async () => {
  let active = 0
  let peak = 0
  const f = fakeFetch(async url => {
    active++
    peak = Math.max(peak, active)
    await new Promise(r => setTimeout(r, 10))
    active--
    const name = decodeURIComponent(url.slice(base.length))
    return packument(name, '1.0.0')
  })
  const names = Array.from({length: 10}, (_, i) => `p${i}`)
  const out = await lookupMany(f, base, [...names, ...names])
  assert.equal(f.calls.length, 10)
  assert.ok(peak <= 4, `peak ${peak}`)
  assert.equal(out.size, 10)
})

test('private registries and internal scopes are skipped', () => {
  const plain = readRegistryConfig([], null, {})
  assert.equal(skipReason('lodash', plain, base, new Set()), null)
  assert.match(skipReason('@acme/x', plain, base, new Set(['@acme'])), /local workspace/)
  const dir = fixture({'.npmrc': '@corp:registry=https://npm.corp.example/\n//npm.corp.example/:_authToken=SECRET\n'})
  const scoped = readRegistryConfig([dir], null, {})
  assert.match(skipReason('@corp/lib', scoped, base, new Set()), /private registry/)
  assert.equal(skipReason('lodash', scoped, base, new Set()), null)
  assert.ok(!JSON.stringify([...scoped.privateScopes]).includes('SECRET'))
  const custom = readRegistryConfig([], null, {npm_config_registry: 'https://mirror.example/'})
  assert.match(skipReason('lodash', custom, base, new Set()), /custom registry/)
  const home = fixture({'.npmrc': 'registry=https://registry.npmjs.org/\n'})
  assert.equal(skipReason('lodash', readRegistryConfig([], home, {}), base, new Set()), null)
})
