import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'
import {fixture, run} from '../helpers.mjs'

const schema = JSON.parse(readFileSync(new URL('../../docs/schema-v1.json', import.meta.url), 'utf8'))
const types = readFileSync(new URL('../../src/types.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function codesOf(typeName) {
  const block = types.split(`export type ${typeName} =`)[1].split('\n\n')[0]
  return [...block.matchAll(/'([A-Z_]+)'/g)].map(m => m[1])
}

/** Small structural validator for the subset of JSON Schema used in schema-v1.json. */
function validate(value, s, at = '$') {
  if (s.const !== undefined) assert.deepEqual(value, s.const, at)
  if (s.enum) assert.ok(s.enum.includes(value), `${at}: ${JSON.stringify(value)} not in enum`)
  if (s.type === 'object') {
    assert.equal(typeof value, 'object', at)
    for (const k of s.required ?? []) assert.ok(k in value, `${at}.${k} required`)
    for (const [k, v] of Object.entries(value)) {
      assert.ok(s.properties[k] || s.additionalProperties !== false, `${at}.${k} not allowed`)
      if (s.properties[k]) validate(v, s.properties[k], `${at}.${k}`)
    }
  }
  if (s.type === 'array') {
    assert.ok(Array.isArray(value), at)
    value.forEach((v, i) => validate(v, s.items, `${at}[${i}]`))
  }
  if (s.type === 'string') assert.equal(typeof value, 'string', at)
  if (s.type === 'integer') assert.ok(Number.isInteger(value) && value >= (s.minimum ?? -Infinity), at)
}

test('schema code lists match the source of truth', () => {
  assert.deepEqual(schema.properties.issues.items.properties.code.enum, codesOf('IssueCode'))
  assert.deepEqual(schema.properties.warnings.items.properties.code.enum, codesOf('WarningCode'))
  assert.deepEqual(schema.properties.errors.items.properties.code.enum, codesOf('ErrorCode'))
})

test('real outputs validate against schema v1, including error envelopes', async () => {
  const dir = fixture({
    'package.json': {name: 'r', workspaces: ['a/*']},
    'package-lock.json': '{}',
    'tsconfig.json': {compilerOptions: {paths: {'@x/*': ['nope/*']}}},
    'a/b/package.json': {name: 'b'},
    'a/b/i.ts': `import 'zod'\nimport '@x/y'\nimport 'JSONStream'\nrequire(n)\nimport 'raw!x'\n`,
    'a/c/package.json': {name: 'c'},
    'a/c/i.js': `require('b')\n`,
  })
  const outputs = [
    await run(['check', dir, '--json']),
    await run(['fix', dir, '--dry-run', '--json']),
    await run(['check', '--nope', '--json']),
    await run(['fix', dir, '--only', 'zod', '--yes', '--json']),
    await run(['check', `${dir}/missing`, '--json']),
  ]
  for (const o of outputs) {
    const j = o.json()
    validate(j, schema)
    assert.equal(j.exitCode, o.code)
  }
  const codes = outputs[0].json().issues.map(i => i.code).sort()
  assert.deepEqual(codes, ['ALIAS_UNRESOLVED', 'LOCAL_UNDECLARED', 'NONSTANDARD_NAME', 'UNDECLARED'])
})
