import {readFileSync} from 'node:fs'
import path from 'node:path'
import {parseArgs} from 'node:util'
import {applyChange, takeSnapshot, trackedFiles, type Runner} from './apply.js'
import {isValidPackageName} from './classify.js'
import {isManagerName} from './manager.js'
import {plan, type PlannedChange} from './plan.js'
import {lookupMany, readRegistryConfig, skipReason, type FetchLike} from './registry.js'
import {exitCodeFor, renderJson, renderText, type TextExtras} from './render.js'
import {compareDiagnostics, compareIssues, scan} from './scan.js'
import type {Action, ErrorEntry, Issue, ManagerName, Report, ScanResult, Warning} from './types.js'

export interface Io {
  stdout(text: string): void
  stderr(text: string): void
  prompt(question: string): Promise<string>
  fetch: FetchLike
  runner: Runner
  /** stdin and stderr are terminals, so questions can be asked. */
  interactive: boolean
  color: boolean
  cwd: string
  env: Record<string, string | undefined>
  home: string | null
  platform: NodeJS.Platform
  /** Registry for lookups. Not exposed as a CLI option; tests inject a local one. */
  registryBase: string
}

export function version(): string {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {version: string}
  return pkg.version
}

export const HELP = `bni - find imports missing from the package.json that owns the code

Usage
  bni [check] [folder] [--json] [--verify] [--pm <manager>]
  bni fix [folder] [--dry-run] [--workspace <path>] [--only <names>] [--dev] [--yes] [--json] [--pm <manager>]
  bni help | --help
  bni --version

Commands
  check   Default. Read-only and offline: no network, no installs, no file changes.
          At a workspace root every member is checked; in a member only that member.
  fix     Add missing dependencies to one package.json with npm or pnpm, then check again.

Options
  --json            Print one JSON document (schema v1) to stdout.
  --verify          check: ask the public npm registry whether each missing name exists.
                    Sends only the missing package names to registry.npmjs.org. Names routed to a
                    private registry or sharing a scope with local workspace packages are skipped.
  --dry-run         fix: show the commands without network access or changes.
  --workspace PATH  fix: the package to change, relative to the folder. Required when several
                    package.json files have missing dependencies.
  --only NAMES      fix: comma-separated exact package names to add. Nothing else is touched.
  --dev             fix: add the selected names to devDependencies.
  --yes, -y         fix: skip the questions. Requires --only. Also counts as consent to look up the
                    --only names on registry.npmjs.org. Never forces unverified or ambiguous names.
  --pm NAME         npm, pnpm, yarn or bun, used only when no packageManager field or lockfile says.

Without a terminal (CI, agents, --json), fix needs both --yes and --only to change files.
Only run fix in repositories you trust: the package manager reads the project's config.

Exit codes
  0  nothing to report
  1  undeclared dependencies or items to review remain (also when a fix is declined)
  2  invalid arguments, incomplete analysis, failed verification or failed install
`

interface Parsed {
  command: 'check' | 'fix' | 'help' | 'version'
  dir: string
  json: boolean
  verify: boolean
  dryRun: boolean
  workspace: string | null
  only: string[] | null
  dev: boolean
  yes: boolean
  pm: ManagerName | null
}

type ParseResult = {ok: true; value: Parsed} | {ok: false; message: string; json: boolean}

const COMMANDS = new Set(['check', 'fix', 'help', 'version'])
const FIX_ONLY = ['dry-run', 'workspace', 'only', 'dev', 'yes'] as const

export function parseCli(argv: string[], cwd: string): ParseResult {
  const json = argv.includes('--json')
  let parsed
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        json: {type: 'boolean'},
        verify: {type: 'boolean'},
        'dry-run': {type: 'boolean'},
        workspace: {type: 'string'},
        only: {type: 'string', multiple: true},
        dev: {type: 'boolean'},
        yes: {type: 'boolean', short: 'y'},
        pm: {type: 'string'},
        help: {type: 'boolean', short: 'h'},
        version: {type: 'boolean', short: 'v'},
      },
    })
  } catch (error) {
    return {ok: false, message: (error as Error).message.split('\n')[0] ?? 'invalid arguments', json}
  }
  const {values, positionals} = parsed
  const pos = [...positionals]
  let command: Parsed['command'] = 'check'
  if (pos[0] !== undefined && COMMANDS.has(pos[0])) command = pos.shift() as Parsed['command']
  if (values.help) command = 'help'
  else if (values.version) command = 'version'
  if (command === 'help' || command === 'version') {
    return {ok: true, value: {command, dir: cwd, json, verify: false, dryRun: false, workspace: null, only: null, dev: false, yes: false, pm: null}}
  }
  if (pos.length > 1) return {ok: false, message: `expected one folder, got: ${pos.join(' ')}`, json}
  if (command === 'check') {
    const used = FIX_ONLY.filter(k => values[k] !== undefined)
    if (used.length) return {ok: false, message: `${used.map(k => `--${k}`).join(', ')} only work with "bni fix"`, json}
  }
  if (command === 'fix' && values.verify) return {ok: false, message: '--verify only works with "bni check"; fix always verifies before installing', json}
  let pm: ManagerName | null = null
  if (values.pm !== undefined) {
    if (!isManagerName(values.pm)) return {ok: false, message: `--pm must be npm, pnpm, yarn or bun (got "${values.pm}")`, json}
    pm = values.pm
  }
  let only: string[] | null = null
  if (values.only) {
    only = [...new Set(values.only.flatMap(v => v.split(',')).map(v => v.trim()))]
    if (only.some(n => n === '')) return {ok: false, message: '--only has an empty name', json}
    const bad = only.filter(n => !isValidPackageName(n))
    if (bad.length) return {ok: false, message: `--only expects exact, valid package names (got: ${bad.join(', ')})`, json}
  }
  if (values.workspace !== undefined && values.workspace.trim() === '') return {ok: false, message: '--workspace needs a path', json}
  return {
    ok: true,
    value: {
      command,
      dir: path.resolve(cwd, pos[0] ?? '.'),
      json,
      verify: values.verify ?? false,
      dryRun: values['dry-run'] ?? false,
      workspace: values.workspace ?? null,
      only,
      dev: values.dev ?? false,
      yes: values.yes ?? false,
      pm,
    },
  }
}

function report(manager: ManagerName | null, issues: Issue[], warnings: Warning[], errors: ErrorEntry[], actions: Action[], exitOverride?: 0 | 1 | 2): Report {
  const exitCode = exitOverride ?? exitCodeFor(errors, issues)
  return {
    schemaVersion: 1,
    manager,
    issues: [...issues].sort(compareIssues),
    warnings: [...warnings].sort(compareDiagnostics),
    errors: [...errors].sort(compareDiagnostics),
    actions,
    exitCode,
  }
}

function emit(io: Io, parsed: Pick<Parsed, 'json'>, rep: Report, extras: TextExtras): number {
  io.stdout(parsed.json ? renderJson(rep) : renderText(rep, io.color, extras))
  return rep.exitCode
}

function folderArg(io: Io, dir: string): string {
  const r = path.relative(io.cwd, dir).split(path.sep).join('/')
  if (r === '') return '.'
  return /^[A-Za-z0-9_./@-]+$/.test(r) ? r : `'${r.replace(/'/g, `'\\''`)}'`
}

function fixHint(io: Io, result: ScanResult, dir: string): string | null {
  const fixable = result.issues.filter(i => i.code === 'UNDECLARED')
  if (!fixable.length) return null
  const manifests = [...new Set(fixable.map(i => i.manifest))]
  const first = manifests[0] as string
  const names = fixable.filter(i => i.manifest === first).map(i => i.package)
  const pkg = result.packages.find(p => p.manifest === first)
  const ws = pkg && (pkg.relDir || manifests.length > 1) ? ` --workspace ${pkg.relDir || '.'}` : ''
  return `Preview: bni fix ${folderArg(io, dir)}${ws} --only ${names.join(',')} --dry-run`
}

async function annotateRegistry(io: Io, result: ScanResult, names: Set<string>): Promise<{issues: Issue[]; warnings: Warning[]; errors: ErrorEntry[]}> {
  const config = readRegistryConfig([...new Set([...result.packages.map(p => p.dir), result.projectRoot])], io.home, io.env)
  const localScopes = new Set([...result.localNames.keys()].filter(n => n.startsWith('@')).map(n => n.slice(0, n.indexOf('/'))))
  const warnings: Warning[] = []
  const errors: ErrorEntry[] = []
  const skipped = new Map<string, string>()
  const query: string[] = []
  for (const name of names) {
    const reason = skipReason(name, config, io.registryBase, localScopes)
    if (reason) skipped.set(name, reason)
    else query.push(name)
  }
  const looked = query.length ? await lookupMany(io.fetch, io.registryBase, query) : new Map()
  const issues = result.issues.map(issue => {
    if (issue.code !== 'UNDECLARED' || !names.has(issue.package)) return issue
    const skip = skipped.get(issue.package)
    if (skip) return {...issue, registry: 'skipped' as const, reason: skip}
    const r = looked.get(issue.package)
    if (!r) return issue
    const next: Issue = {...issue, registry: r.status}
    delete next.version
    delete next.reason
    if (r.version) next.version = r.version
    if (r.reason) next.reason = r.reason
    return next
  })
  for (const [name, reason] of [...skipped].sort()) warnings.push({code: 'REGISTRY_SKIPPED', message: `${name}: not looked up (${reason})`})
  for (const [name, r] of [...looked].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (r.status === 'unknown') errors.push({code: 'REGISTRY_UNKNOWN', message: `${name}: registry lookup failed (${r.reason}); not verified`})
  }
  return {issues: issues.map(i => orderFields(i)), warnings, errors}
}

function orderFields(i: Issue): Issue {
  const o: Issue = {code: i.code, manifest: i.manifest, package: i.package, section: i.section, registry: i.registry, references: i.references}
  const {references, ...head} = o
  const extra: Partial<Issue> = {}
  if (i.version !== undefined) extra.version = i.version
  if (i.reason !== undefined) extra.reason = i.reason
  return {...head, ...extra, references} as Issue
}

async function runCheck(io: Io, args: Parsed): Promise<number> {
  const result = scan({dir: args.dir, pm: args.pm})
  let {issues, warnings, errors} = result
  if (args.verify && errors.length === 0) {
    const names = new Set(issues.filter(i => i.code === 'UNDECLARED').map(i => i.package))
    if (names.size) {
      if (!args.json) io.stderr(`Looking up ${names.size} name${names.size === 1 ? '' : 's'} on ${new URL(io.registryBase).host}\n`)
      const r = await annotateRegistry(io, result, names)
      issues = r.issues
      warnings = [...warnings, ...r.warnings]
      errors = [...errors, ...r.errors]
    }
  }
  const rep = report(result.manager.name, issues, warnings, errors, [])
  return emit(io, args, rep, {command: 'check', fileCount: result.fileCount, hint: errors.length ? null : fixHint(io, result, args.dir)})
}

async function ask(io: Io, question: string): Promise<boolean> {
  const answer = (await io.prompt(`${question} [y/N] `)).trim().toLowerCase()
  return answer === 'y' || answer === 'yes'
}

async function runFix(io: Io, args: Parsed): Promise<number> {
  const extras: TextExtras = {command: 'fix'}
  const first = scan({dir: args.dir, pm: args.pm})
  extras.fileCount = first.fileCount
  if (first.errors.length) return emit(io, args, report(first.manager.name, first.issues, first.warnings, first.errors, []), extras)

  if (args.dryRun) {
    const p = plan(first, {workspace: args.workspace, only: args.only, dev: args.dev, preview: true})
    const rep = report(first.manager.name, first.issues, [...first.warnings, ...p.warnings], p.errors, p.changes.map(c => c.action))
    return emit(io, args, rep, {...extras, heading: 'Dry run: nothing was looked up, installed or written.'})
  }

  const fail = (errors: ErrorEntry[], actions: Action[] = [], warnings: Warning[] = []) =>
    emit(io, args, report(first.manager.name, first.issues, [...first.warnings, ...warnings], errors, actions), extras)
  if (args.yes && !args.only) return fail([{code: 'CONFIRMATION_REQUIRED', message: '--yes needs --only with the exact names to add'}])

  const p0 = plan(first, {workspace: args.workspace, only: args.only, dev: args.dev})
  if (p0.errors.length) return fail(p0.errors)
  const pending = p0.changes.filter(c => c.action.status === 'planned')
  const skippedActions = p0.changes.filter(c => c.action.status === 'skipped').map(c => c.action)
  if (pending.length === 0) {
    if (!first.manager.name && first.issues.some(i => i.code === 'UNDECLARED')) {
      return fail([{code: first.manager.problem?.code ?? 'MANAGER_UNKNOWN', message: first.manager.problem?.message ?? 'package manager unknown'}])
    }
    return emit(io, args, report(first.manager.name, first.issues, [...first.warnings, ...p0.warnings], [], skippedActions), {...extras, heading: 'Nothing to add.'})
  }
  const change = pending[0] as PlannedChange
  const manager = first.manager.name
  if (manager !== 'npm' && manager !== 'pnpm') {
    return fail([{code: 'MANAGER_UNSUPPORTED', message: `bni does not run ${manager} in 2.0; run the planned command yourself`}], [{...change.action, status: 'skipped'}])
  }
  if (io.platform === 'win32') {
    return fail([{code: 'PLATFORM_UNSUPPORTED', message: 'bni fix does not run package managers on Windows in 2.0; use --dry-run and run the command yourself'}], [{...change.action, status: 'skipped'}])
  }
  const interactive = io.interactive && !args.json
  if (!interactive && !(args.yes && args.only)) {
    return fail([{code: 'CONFIRMATION_REQUIRED', message: 'no terminal to confirm: pass --only <names> and --yes to change files, or --dry-run to preview'}], [{...change.action, status: 'skipped'}])
  }

  // Registry consent: --yes with --only covers exactly the --only names; otherwise ask.
  const names = new Set(change.names)
  const host = new URL(io.registryBase).host
  if (!args.yes) {
    const ok = await ask(io, `Look up ${[...names].join(', ')} on ${host} to find the exact versions?`)
    if (!ok) {
      return emit(io, args, report(manager, first.issues, first.warnings, [], [{...change.action, status: 'skipped', note: 'registry lookup declined; nothing changed'}], 1), extras)
    }
  }
  const reg = await annotateRegistry(io, first, names)
  const regIssues = reg.issues
  const blocked: ErrorEntry[] = [...reg.errors]
  const versions = new Map<string, string>()
  for (const issue of regIssues) {
    if (!names.has(issue.package) || issue.manifest !== change.pkg.manifest) continue
    if (issue.registry === 'found' && issue.version) versions.set(issue.package, issue.version)
    else if (issue.registry === 'not_found') blocked.push({code: 'REGISTRY_NOT_FOUND', message: `${issue.package}: ${issue.reason ?? 'not found'}; not installed`})
    else if (issue.registry === 'skipped') blocked.push({code: 'REGISTRY_SKIPPED', message: `${issue.package}: ${issue.reason ?? 'not looked up'}; bni only installs versions it verified`})
  }
  if (blocked.length) {
    return emit(io, args, report(manager, regIssues, [...first.warnings, ...reg.warnings], blocked, [{...change.action, status: 'skipped'}]), extras)
  }

  const p1 = plan(first, {workspace: args.workspace, only: args.only, dev: args.dev, versions})
  const final = p1.changes.find(c => c.action.status === 'planned')
  if (p1.errors.length || !final) return fail(p1.errors.length ? p1.errors : [{code: 'INTERNAL_ERROR', message: 'plan changed unexpectedly'}])
  const snapshot = takeSnapshot(trackedFiles(first, final))

  if (!args.yes) {
    const lines = [
      '',
      `Manifest:  ${final.pkg.manifest} (${final.section})`,
      `Manager:   ${manager}`,
      `Packages:  ${final.names.map(n => `${n}@${versions.get(n)}`).join(', ')}`,
      `Command:   ${final.action.argv.join(' ')}`,
      `Directory: ${final.action.cwd}`,
      'Install scripts are disabled (--ignore-scripts).',
      '',
    ]
    io.stderr(lines.join('\n'))
    if (!(await ask(io, 'Run this command?'))) {
      return emit(io, args, report(manager, regIssues, first.warnings, [], [{...final.action, status: 'skipped', note: 'declined; nothing changed'}], 1), extras)
    }
  }

  const outcome = await applyChange({result: first, change: final, snapshot, runner: io.runner, env: io.env, platform: io.platform})
  const after = scan({dir: args.dir, pm: args.pm})
  const action: Action = {...final.action, status: outcome.ok ? 'applied' : 'failed'}
  if (outcome.changed.length) action.note = `changed: ${outcome.changed.join(', ')}`
  const errors = [...outcome.errors, ...after.errors]
  return emit(io, args, report(after.manager.name ?? manager, after.issues, after.warnings, errors, [...skippedActions, action]), {
    ...extras,
    fileCount: after.fileCount,
    heading: outcome.ok ? 'Installed. Checked again:' : undefined,
  })
}

export async function runCli(argv: string[], io: Io): Promise<number> {
  const parsed = parseCli(argv, io.cwd)
  if (!parsed.ok) {
    if (parsed.json) {
      io.stdout(renderJson(report(null, [], [], [{code: 'INVALID_ARGUMENT', message: parsed.message}], [])))
    } else {
      io.stderr(`bni: ${parsed.message}\nRun "bni --help" for usage.\n`)
    }
    return 2
  }
  const args = parsed.value
  if (args.command === 'help') {
    io.stdout(HELP)
    return 0
  }
  if (args.command === 'version') {
    io.stdout(`${version()}\n`)
    return 0
  }
  try {
    return args.command === 'check' ? await runCheck(io, args) : await runFix(io, args)
  } catch (error) {
    const message = `unexpected failure: ${(error as Error).message ?? String(error)}`
    if (args.json) io.stdout(renderJson(report(null, [], [], [{code: 'INTERNAL_ERROR', message}], [])))
    else io.stderr(`bni: ${message}\n`)
    return 2
  }
}
