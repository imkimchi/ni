import path from 'node:path'
import {spawn} from 'node:child_process'
import {hashFile, isInside, readJson, realpath, rel, isRecord} from './fsutil.js'
import {LOCKFILES} from './manager.js'
import type {PlannedChange} from './plan.js'
import type {ErrorEntry, ScanResult} from './types.js'

export interface RunResult {
  code: number | null
  /** Set when the program could not be started (e.g. ENOENT). */
  spawnError?: string
}

export type Runner = (argv: string[], cwd: string, env: Record<string, string | undefined>) => Promise<RunResult>

/** Default runner: argument array, no shell, child output sent to stderr so stdout stays machine-readable. */
export const spawnRunner: Runner = (argv, cwd, env) =>
  new Promise(resolve => {
    const [cmd, ...args] = argv
    if (!cmd) return resolve({code: null, spawnError: 'empty command'})
    const child = spawn(cmd, args, {cwd, env, shell: false, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true})
    child.stdout.on('data', chunk => process.stderr.write(chunk))
    child.stderr.on('data', chunk => process.stderr.write(chunk))
    child.on('error', error => resolve({code: null, spawnError: (error as NodeJS.ErrnoException).code ?? error.message}))
    child.on('close', code => resolve({code}))
  })

export interface Snapshot {
  files: Map<string, string | null>
}

/** Files a fix may touch: the target manifest and the lockfiles at the project root. */
export function trackedFiles(result: ScanResult, change: PlannedChange): string[] {
  const files = new Set<string>([path.join(change.pkg.dir, 'package.json')])
  for (const [lock] of LOCKFILES) files.add(path.join(result.projectRoot, lock))
  return [...files].sort()
}

export function takeSnapshot(files: string[]): Snapshot {
  return {files: new Map(files.map(f => [f, hashFile(f)]))}
}

export function changedFiles(before: Snapshot): string[] {
  return [...before.files].filter(([f, h]) => hashFile(f) !== h).map(([f]) => f)
}

export interface ApplyContext {
  result: ScanResult
  change: PlannedChange
  snapshot: Snapshot
  runner: Runner
  env: Record<string, string | undefined>
  platform: NodeJS.Platform
}

export interface ApplyOutcome {
  ok: boolean
  errors: ErrorEntry[]
  changed: string[]
}

/** Execute one approved change after re-checking that nothing moved since it was planned. */
export async function applyChange(ctx: ApplyContext): Promise<ApplyOutcome> {
  const {result, change, snapshot, runner, env, platform} = ctx
  const relOf = (f: string) => rel(result.root, f)
  const fail = (error: ErrorEntry, changed: string[] = []): ApplyOutcome => ({ok: false, errors: [error], changed})

  if (platform === 'win32') {
    return fail({code: 'PLATFORM_UNSUPPORTED', message: 'bni fix does not run package managers on Windows in 2.0; run the planned command yourself'})
  }
  if (change.action.manager !== 'npm' && change.action.manager !== 'pnpm') {
    return fail({code: 'MANAGER_UNSUPPORTED', message: `bni does not run ${change.action.manager} in 2.0; run the planned command yourself`})
  }

  // Re-check the target directory: it must still resolve inside the project, to the same place.
  let real: string
  try {
    real = realpath(change.cwdAbs)
  } catch {
    return fail({code: 'TARGET_CHANGED', message: `${relOf(change.cwdAbs)} no longer exists; nothing was run`})
  }
  if (real !== change.cwdAbs || !isInside(result.projectRoot, real)) {
    return fail({code: 'TARGET_CHANGED', message: `${relOf(change.cwdAbs)} now resolves somewhere else; nothing was run`})
  }
  const moved = changedFiles(snapshot)
  if (moved.length) {
    return fail({code: 'TARGET_CHANGED', message: `${moved.map(relOf).join(', ')} changed after the plan was shown; nothing was run. Run bni again`})
  }

  const run = await runner(change.action.argv, change.cwdAbs, env)
  const changed = changedFiles(snapshot).map(relOf)
  if (run.spawnError) {
    const notFound = run.spawnError === 'ENOENT'
    return fail(
      {
        code: notFound ? 'MANAGER_NOT_FOUND' : 'INSTALL_FAILED',
        message: notFound ? `${change.action.manager} was not found on PATH; install it or run the planned command yourself` : `could not start ${change.action.manager}: ${run.spawnError}`,
      },
      changed,
    )
  }
  if (run.code !== 0) {
    const touched = changed.length ? `files changed: ${changed.join(', ')}; review them with git diff` : 'no tracked files changed'
    return fail({code: 'INSTALL_FAILED', message: `${change.action.argv[0]} exited with code ${run.code}; ${touched}. bni did not undo anything. Retry: bni fix again after fixing the cause`}, changed)
  }

  // Confirm the manifest now declares every name at the exact version, in the intended section.
  const manifestFile = path.join(change.pkg.dir, 'package.json')
  const json = readJson(manifestFile)
  const section = json.ok && isRecord(json.value) ? json.value[change.section] : undefined
  const missing: string[] = []
  for (const spec of change.action.argv.slice(-change.names.length)) {
    const at = spec.lastIndexOf('@')
    const name = spec.slice(0, at)
    const version = spec.slice(at + 1)
    const declared = isRecord(section) ? section[name] : undefined
    if (declared !== version) missing.push(`${name}@${version}`)
  }
  if (missing.length) {
    return fail({code: 'POST_INSTALL_MISMATCH', file: change.pkg.manifest, message: `${change.pkg.manifest} does not declare ${missing.join(', ')} in ${change.section} after install; files changed: ${changed.join(', ') || 'none'}`}, changed)
  }
  return {ok: true, errors: [], changed}
}
