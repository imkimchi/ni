// Pack the real tarball, install it into an empty temp project, and exercise the installed bin.
import assert from 'node:assert/strict'
import {execFileSync, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const work = mkdtempSync(path.join(os.tmpdir(), 'bni-pack-'))
const keep = process.argv.includes('--keep')
try {
  const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', work], {cwd: root, encoding: 'utf8'}))[0]
  const tarball = path.join(work, packed.filename)
  const files = packed.files.map(f => f.path).sort()
  console.log(`packed ${packed.filename} (${packed.files.length} files, ${packed.size} bytes)`)
  for (const f of files) assert.ok(/^(dist\/|docs\/|README\.md$|LICENSE$|CHANGELOG\.md$|package\.json$)/.test(f), `unexpected file in tarball: ${f}`)
  for (const f of ['dist/cli.js', 'dist/core.js', 'README.md', 'LICENSE', 'CHANGELOG.md', 'docs/schema-v1.json']) assert.ok(files.includes(f), `missing ${f}`)
  assert.ok(!files.some(f => f.startsWith('test/') || f.startsWith('src/')), 'no sources or tests')

  const consumer = path.join(work, 'consumer')
  mkdirSync(consumer)
  writeFileSync(path.join(consumer, 'package.json'), '{"name":"consumer","private":true}\n')
  execFileSync('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarball], {cwd: consumer, stdio: 'inherit'})
  const bin = path.join(consumer, 'node_modules', '.bin', process.platform === 'win32' ? 'bni.cmd' : 'bni')
  const installed = JSON.parse(readFileSync(path.join(consumer, 'node_modules/better-npm-install/package.json'), 'utf8'))
  assert.deepEqual(installed.bin, {bni: 'dist/cli.js'})
  assert.ok(!('ni' in installed.bin), 'no ni alias')

  const exec = (args, cwd) => spawnSync(bin, args, {cwd, encoding: 'utf8', shell: process.platform === 'win32'})
  const help = exec(['help'], consumer)
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /bni fix/)
  assert.equal(exec(['--version'], consumer).stdout.trim(), installed.version)

  const project = path.join(work, 'project')
  mkdirSync(path.join(project, 'apps/web/src'), {recursive: true})
  writeFileSync(path.join(project, 'package.json'), '{"name":"root","private":true,"dependencies":{"date-fns":"4.1.0"}}\n')
  writeFileSync(path.join(project, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n')
  writeFileSync(path.join(project, 'pnpm-lock.yaml'), "lockfileVersion: '9.0'\n")
  writeFileSync(path.join(project, 'apps/web/package.json'), '{"name":"web","version":"1.0.0"}\n')
  writeFileSync(path.join(project, 'apps/web/src/cart.ts'), 'import {format} from "date-fns/format"\n')
  const check = exec(['check', '.', '--json'], project)
  assert.equal(check.status, 1, check.stderr)
  assert.equal(JSON.parse(check.stdout).issues[0].manifest, 'apps/web/package.json')
  const dry = exec(['fix', '.', '--dry-run', '--json'], project)
  assert.equal(dry.status, 1, dry.stderr)
  assert.deepEqual(JSON.parse(dry.stdout).actions[0].argv, ['pnpm', 'add', '--ignore-scripts', '--save-exact', 'date-fns'])

  const sha = createHash('sha256').update(readFileSync(tarball)).digest('hex')
  console.log(`ok: help, check and fix --dry-run work from the installed tarball\nsha256 ${sha}`)
  if (keep) console.log(`kept ${tarball}`)
} finally {
  if (!keep) rmSync(work, {recursive: true, force: true})
}
