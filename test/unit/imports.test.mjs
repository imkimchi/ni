import assert from 'node:assert/strict'
import test from 'node:test'
import {scanImports} from '../../dist/core.js'

const specs = r => r.imports.map(i => i.specifier)

test('collects every static import form with exact positions', () => {
  const src = [
    `import a from "dq-default"`,
    `import {b} from 'sq-named'`,
    `import 'side-effect'`,
    `export {c} from "re-export"`,
    `export * from 're-all'`,
    `import type {T} from 'type-only'`,
    `import x = require('import-equals')`,
    `const r = require("required")`,
    'const t = require(`template-req`)',
    `const d = await import('dynamic')`,
    `type Q = import('type-import').Q`,
  ].join('\n')
  const r = scanImports('a.ts', src)
  assert.deepEqual(specs(r), ['dq-default', 'sq-named', 'side-effect', 're-export', 're-all', 'type-only', 'import-equals', 'required', 'template-req', 'dynamic', 'type-import'])
  assert.deepEqual(r.imports[0], {specifier: 'dq-default', line: 1, column: 15, typeOnly: false})
  assert.equal(r.imports.find(i => i.specifier === 'type-only').typeOnly, true)
  assert.equal(r.imports.find(i => i.specifier === 'type-import').typeOnly, true)
  assert.equal(r.parseError, null)
})

test('ignores comments, plain strings and shadowed require', () => {
  const src = [
    `// import a from 'commented'`,
    `/* require('block-commented') */`,
    `const s = "import x from 'in-string'"`,
    `const u = 'require("also-string")'`,
    `function f(require) { return require('shadowed-param') }`,
    `{ const require = () => 0; require('shadowed-block') }`,
    `obj.require('member-call')`,
    `require('real')`,
  ].join('\n')
  assert.deepEqual(specs(scanImports('a.js', src)), ['real'])
})

test('all-type named imports and exports are type-only, mixed are not', () => {
  const r = scanImports('a.ts', `import {type A, type B} from 'all-type'\nimport {type C, d} from 'mixed'\nexport type {E} from 'export-type'`)
  assert.deepEqual(r.imports.map(i => [i.specifier, i.typeOnly]), [['all-type', true], ['mixed', false], ['export-type', true]])
})

test('computed require and import() become warnings, not imports', () => {
  const r = scanImports('a.js', `const n = 'x'\nrequire(n)\nimport(\`./\${n}\`)`)
  assert.deepEqual(r.imports, [])
  assert.deepEqual(r.computed.map(c => [c.kind, c.line]), [['require', 2], ['import', 3]])
})

test('parses JSX in .jsx, .js and .tsx', () => {
  for (const file of ['a.jsx', 'a.js', 'a.tsx']) {
    const r = scanImports(file, `import React from 'react'\nexport const A = () => <div className="x">{1}</div>`)
    assert.equal(r.parseError, null, file)
    assert.deepEqual(specs(r), ['react'])
  }
})

test('reports syntax errors with a location', () => {
  const r = scanImports('bad.ts', `import a from 'ok'\nconst = ;\n`)
  assert.ok(r.parseError)
  assert.equal(r.parseError.line, 2)
})
