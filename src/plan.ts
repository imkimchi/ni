import {isValidPackageName} from './classify.js'
import {rel} from './fsutil.js'
import type {Action, ErrorEntry, Issue, ManagerName, PackageInfo, ScanResult, Section, Warning} from './types.js'

export interface PlanOptions {
  workspace?: string | null
  only?: string[] | null
  dev?: boolean
  /** Preview every fixable manifest instead of requiring a single target. */
  preview?: boolean
  /** Exact versions confirmed by the registry; names without one are planned unversioned. */
  versions?: Map<string, string>
}

export interface PlannedChange {
  pkg: PackageInfo
  section: Section
  names: string[]
  /** Selected names already declared in the target manifest (nothing to do). */
  satisfied: string[]
  cwdAbs: string
  action: Action
}

export interface PlanResult {
  changes: PlannedChange[]
  errors: ErrorEntry[]
  warnings: Warning[]
}

export function buildArgv(manager: ManagerName, projectRoot: string, pkg: PackageInfo, section: Section, specs: string[]): {cwdAbs: string; argv: string[]} {
  const dev = section === 'devDependencies'
  switch (manager) {
    case 'npm': {
      const ws = pkg.dir === projectRoot ? [] : ['--workspace', rel(projectRoot, pkg.dir)]
      return {cwdAbs: projectRoot, argv: ['npm', 'install', '--ignore-scripts', '--save-exact', ...(dev ? ['--save-dev'] : []), ...ws, ...specs]}
    }
    case 'pnpm':
      return {cwdAbs: pkg.dir, argv: ['pnpm', 'add', '--ignore-scripts', '--save-exact', ...(dev ? ['--save-dev'] : []), ...(pkg.isWorkspaceRoot ? ['-w'] : []), ...specs]}
    case 'yarn':
      return {cwdAbs: pkg.dir, argv: ['yarn', 'add', '--exact', ...(dev ? ['--dev'] : []), ...specs]}
    case 'bun':
      return {cwdAbs: pkg.dir, argv: ['bun', 'add', '--exact', ...(dev ? ['--dev'] : []), ...specs]}
  }
}

export function fixableIssues(result: ScanResult): Issue[] {
  return result.issues.filter(i => i.code === 'UNDECLARED')
}

function normalizeWorkspaceArg(arg: string): string {
  return arg.replace(/\\/g, '/').replace(/^\.\/+/, '').replace(/\/+$/, '').replace(/\/package\.json$/, '')
}

/**
 * Turn diagnostics into structured commands. Pure: no I/O, no network.
 * Text and JSON output both render the actions produced here.
 */
export function plan(result: ScanResult, options: PlanOptions = {}): PlanResult {
  const errors: ErrorEntry[] = []
  const warnings: Warning[] = []
  const changes: PlannedChange[] = []
  const manager = result.manager.name
  const fixable = fixableIssues(result)

  const only = options.only ?? null
  if (only) {
    const bad = only.filter(n => !isValidPackageName(n))
    if (bad.length) {
      errors.push({code: 'INVALID_ARGUMENT', message: `--only expects exact package names: ${bad.join(', ')}`})
      return {changes, errors, warnings}
    }
  }

  let targets: PackageInfo[]
  if (options.workspace != null) {
    const want = normalizeWorkspaceArg(options.workspace)
    const pkg = result.packages.find(p => p.relDir === (want === '.' ? '' : want))
    if (!pkg) {
      errors.push({code: 'INVALID_ARGUMENT', message: `--workspace ${options.workspace} is not a package in this check (use a path relative to the checked folder)`})
      return {changes, errors, warnings}
    }
    targets = [pkg]
  } else {
    const manifests = new Set(fixable.filter(i => !only || only.includes(i.package)).map(i => i.manifest))
    targets = result.packages.filter(p => manifests.has(p.manifest))
    if (only && targets.length === 0) {
      // Names may already be declared everywhere; fall back to the checked package when it is the only one.
      if (result.packages.length === 1) targets = [...result.packages]
    }
    if (!options.preview && targets.length > 1) {
      errors.push({
        code: 'WORKSPACE_REQUIRED',
        message: `missing dependencies in ${targets.length} manifests (${targets.map(t => t.manifest).join(', ')}); pass --workspace <path> to change one at a time`,
      })
      return {changes, errors, warnings}
    }
  }

  for (const pkg of targets) {
    const candidates = fixable.filter(i => i.manifest === pkg.manifest)
    let selected: Issue[]
    const satisfied: string[] = []
    if (only) {
      selected = []
      const unknown: string[] = []
      for (const name of only) {
        const issue = candidates.find(i => i.package === name)
        if (issue) selected.push(issue)
        else if (pkg.declared.has(name)) satisfied.push(name)
        else unknown.push(name)
      }
      if (unknown.length) {
        errors.push({
          code: 'SELECTION_MISMATCH',
          message: `${unknown.join(', ')} ${unknown.length > 1 ? 'are' : 'is'} not a missing dependency of ${pkg.manifest}; nothing was changed`,
        })
        return {changes: [], errors, warnings}
      }
    } else {
      selected = candidates
    }
    if (selected.length === 0 && satisfied.length === 0) continue

    const bySection = new Map<Section, string[]>()
    for (const issue of selected) {
      const section: Section = options.dev ? 'devDependencies' : (issue.section ?? 'dependencies')
      const list = bySection.get(section) ?? []
      list.push(issue.package)
      bySection.set(section, list)
    }
    if (bySection.size > 1 && !options.preview) {
      const runtime = bySection.get('dependencies') ?? []
      const dev = bySection.get('devDependencies') ?? []
      errors.push({
        code: 'MIXED_SECTIONS',
        message: `selection mixes runtime (${runtime.join(', ')}) and dev-only (${dev.join(', ')}) packages; run fix once per group with --only (add --dev for the dev group)`,
      })
      return {changes: [], errors, warnings}
    }
    if (bySection.size === 0) {
      changes.push({
        pkg,
        section: options.dev ? 'devDependencies' : 'dependencies',
        names: [],
        satisfied,
        cwdAbs: result.projectRoot,
        action: {manifest: pkg.manifest, manager: manager ?? 'npm', cwd: rel(result.root, result.projectRoot), argv: [], status: 'skipped', note: `already declared: ${satisfied.join(', ')}`},
      })
      continue
    }
    if (!manager) {
      warnings.push({code: 'MANAGER_UNDETERMINED', message: `cannot build a command for ${pkg.manifest}: ${result.manager.problem?.message ?? 'package manager unknown'}`})
      continue
    }
    for (const [section, names] of [...bySection].sort(([a], [b]) => (a < b ? -1 : 1))) {
      names.sort()
      const specs = names.map(n => {
        const v = options.versions?.get(n)
        return v ? `${n}@${v}` : n
      })
      const {cwdAbs, argv} = buildArgv(manager, result.projectRoot, pkg, section, specs)
      const unversioned = names.filter(n => !options.versions?.has(n))
      const action: Action = {manifest: pkg.manifest, manager, cwd: rel(result.root, cwdAbs), argv, status: 'planned'}
      const notes: string[] = []
      if (unversioned.length) notes.push(`version not checked: ${unversioned.join(', ')}`)
      if (manager === 'yarn' || manager === 'bun') notes.push(`bni does not run ${manager} in 2.0; run this command yourself`)
      if (satisfied.length) notes.push(`already declared: ${satisfied.join(', ')}`)
      if (notes.length) action.note = notes.join('; ')
      changes.push({pkg, section, names, satisfied, cwdAbs, action})
    }
  }
  return {changes, errors, warnings}
}

export function displayCommand(action: Action): string {
  const q = (s: string) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`)
  const cmd = action.argv.map(q).join(' ')
  return action.cwd === '.' ? cmd : `(cd ${q(action.cwd)} && ${cmd})`
}

