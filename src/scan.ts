import {lstatSync, readFileSync} from 'node:fs'
import path from 'node:path'
import fg from 'fast-glob'
import {classifySpecifier, isDevFile} from './classify.js'
import {isDir, isFile, isInside, realpath, rel} from './fsutil.js'
import {SOURCE_EXTENSIONS, scanImports} from './imports.js'
import {detectManager} from './manager.js'
import {loadAliasConfig, resolveAlias, type AliasConfig} from './tsconfig.js'
import type {ErrorEntry, Issue, ManagerName, PackageInfo, Reference, ScanResult, Section, Warning} from './types.js'
import {
  DEFAULT_IGNORES,
  findWorkspaceRoot,
  nestedManifestDirs,
  readManifest,
  toPackageInfo,
  type Manifest,
} from './workspaces.js'

export interface ScanOptions {
  dir: string
  pm?: ManagerName | null
}

interface Bucket {
  issue: Omit<Issue, 'references' | 'section'>
  refs: Reference[]
  runtime: boolean
}

function emptyResult(root: string, errors: ErrorEntry[]): ScanResult {
  return {
    root,
    projectRoot: root,
    packages: [],
    localNames: new Map(),
    manager: {name: null, lockfiles: []},
    issues: [],
    warnings: [],
    errors,
    fileCount: 0,
  }
}

const SOURCE_GLOB = `**/*.{${SOURCE_EXTENSIONS.join(',')}}`
const DECLARATION_FILE = /\.d\.[cm]?ts$|\.d\.[^.]+\.ts$/

export function compareRefs(a: Reference, b: Reference): number {
  return a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line || a.column - b.column || (a.specifier < b.specifier ? -1 : a.specifier > b.specifier ? 1 : 0)
}

export function compareIssues(a: Issue, b: Issue): number {
  if (a.manifest !== b.manifest) return a.manifest < b.manifest ? -1 : 1
  if (a.package !== b.package) return a.package < b.package ? -1 : 1
  const ra = a.references[0]
  const rb = b.references[0]
  return ra && rb ? compareRefs(ra, rb) : 0
}

export function compareDiagnostics<T extends {code: string; file?: string; line?: number; column?: number; message: string}>(a: T, b: T): number {
  const fa = a.file ?? ''
  const fb = b.file ?? ''
  if (fa !== fb) return fa < fb ? -1 : 1
  const d = (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0)
  if (d) return d
  if (a.code !== b.code) return a.code < b.code ? -1 : 1
  return a.message < b.message ? -1 : a.message > b.message ? 1 : 0
}

/**
 * Read-only analysis of one folder. Never touches the network, never writes, never runs project code.
 * Every call builds its own state, so repeated scans in one process cannot leak into each other.
 */
export function scan(options: ScanOptions): ScanResult {
  const input = path.resolve(options.dir)
  if (!isDir(input)) {
    return emptyResult(input, [{code: 'INVALID_ARGUMENT', message: `not a directory: ${path.basename(input) || input}`}])
  }
  const root = realpath(input)
  if (!isFile(path.join(root, 'package.json'))) {
    return emptyResult(root, [{code: 'MANIFEST_NOT_FOUND', message: 'no package.json in the folder to check; run bni in a package or workspace root'}])
  }
  const errors: ErrorEntry[] = []
  const warnings: Warning[] = []

  const self = readManifest(root, root)
  if (!self.ok) return emptyResult(root, [self.error])

  const wsr = findWorkspaceRoot(root, root)
  if (!wsr.ok) return emptyResult(root, [wsr.error])
  const ws = wsr.root
  const projectRoot = ws?.dir ?? root

  // Packages in scope: the whole workspace when checking its root, otherwise just this package.
  const scope: Manifest[] = [self.manifest]
  const isRootScan = ws?.dir === root
  if (ws && isRootScan) {
    for (const memberDir of ws.members) {
      if (memberDir === root) continue
      const m = readManifest(memberDir, root)
      if (!m.ok) errors.push(m.error)
      else scope.push(m.manifest)
    }
  }

  // Local workspace names come from the whole workspace, even when only one member is checked.
  const localNames = new Map<string, string>()
  const nameOwners = new Map<string, string[]>()
  const allLocal: Manifest[] = []
  if (ws) {
    if (ws.manifest) allLocal.push(ws.manifest)
    for (const d of ws.members) {
      if (d === ws.dir) continue
      const already = scope.find(m => m.dir === d)
      if (already) allLocal.push(already)
      else {
        const m = readManifest(d, root)
        if (m.ok) allLocal.push(m.manifest)
      }
    }
  } else {
    allLocal.push(self.manifest)
  }
  for (const m of allLocal) {
    if (!m.name) continue
    const owners = nameOwners.get(m.name) ?? []
    owners.push(rel(root, path.join(m.dir, 'package.json')))
    nameOwners.set(m.name, owners)
    localNames.set(m.name, rel(root, m.dir))
  }
  for (const [name, owners] of [...nameOwners].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (owners.length > 1) {
      errors.push({code: 'DUPLICATE_WORKSPACE_NAME', file: owners[0], message: `workspace name "${name}" is used by ${owners.sort().join(', ')}`})
    }
  }

  const packages: PackageInfo[] = scope.map(m => toPackageInfo(m, root, ws?.dir === m.dir))
  const manifestByDir = new Map(scope.map(m => [m.dir, m]))

  const rootManifest = ws?.manifest ?? self.manifest
  const manager = detectManager(projectRoot, rootManifest.raw.packageManager, options.pm ?? null)
  if (manager.problem) {
    warnings.push({code: manager.problem.code === 'MANAGER_CONFLICT' ? 'MANAGER_CONFLICT' : 'MANAGER_UNDETERMINED', message: manager.problem.message})
  }

  // Package boundaries: any package.json below the scan folder owns the files under it.
  const boundaries = new Set<string>([root, ...nestedManifestDirs(root)])
  const skippedNested = [...boundaries].filter(d => !manifestByDir.has(d)).sort()
  for (const d of skippedNested) {
    // Only report top-most skipped boundaries, not everything inside them.
    const parentSkipped = skippedNested.some(o => o !== d && isInside(o, d))
    if (!parentSkipped) {
      warnings.push({
        code: 'NESTED_PACKAGE_SKIPPED',
        file: `${rel(root, d)}/package.json`,
        message: `${rel(root, d)} has its own package.json and is not a workspace member in this scan; check it separately`,
      })
    }
  }

  const aliasConfigs = new Map<string, AliasConfig | null>()
  for (const pkg of packages) {
    const loaded = loadAliasConfig(pkg.dir, isInside(projectRoot, pkg.dir) ? projectRoot : pkg.dir, root, warnings)
    if (!loaded.ok) errors.push(loaded.error)
    aliasConfigs.set(pkg.dir, loaded.ok ? loaded.config : null)
  }

  const entries = fg.sync(SOURCE_GLOB, {
    cwd: root,
    ignore: DEFAULT_IGNORES,
    followSymbolicLinks: false,
    onlyFiles: false,
    dot: false,
    caseSensitiveMatch: false,
  })
  entries.sort()

  const pkgByDir = new Map(packages.map(p => [p.dir, p]))
  const rootDeclared = (name: string) => Boolean(ws?.manifest?.declared.has(name))
  const buckets = new Map<string, Bucket>()
  let fileCount = 0

  for (const relPath of entries) {
    if (DECLARATION_FILE.test(relPath)) continue
    const abs = path.join(root, relPath)
    let st
    try {
      st = lstatSync(abs)
    } catch {
      continue
    }
    if (st.isSymbolicLink()) {
      warnings.push({code: 'SYMLINK_SKIPPED', file: relPath, message: `${relPath} is a symbolic link and was not followed`})
      continue
    }
    if (!st.isFile()) continue
    // Owner = deepest boundary containing the file.
    let ownerDir = path.dirname(abs)
    while (!boundaries.has(ownerDir) && ownerDir !== root) ownerDir = path.dirname(ownerDir)
    const pkg = pkgByDir.get(ownerDir)
    if (!pkg) continue
    fileCount++

    let text: string
    try {
      text = readFileSync(abs, 'utf8')
    } catch (error) {
      errors.push({code: 'FILE_READ_ERROR', file: relPath, message: `${relPath}: cannot read file (${(error as NodeJS.ErrnoException).code ?? 'error'})`})
      continue
    }
    const result = scanImports(relPath, text)
    if (result.parseError) {
      const {line, column, message} = result.parseError
      errors.push({code: 'SOURCE_PARSE_ERROR', file: relPath, line, column, message: `${relPath}:${line}:${column}: ${message}`})
      continue
    }
    for (const c of result.computed) {
      warnings.push({
        code: 'COMPUTED_IMPORT',
        file: relPath,
        line: c.line,
        column: c.column,
        message: `${relPath}:${c.line}:${c.column}: ${c.kind === 'require' ? 'require()' : 'import()'} with a computed path cannot be checked`,
      })
    }
    const devFile = isDevFile(pkg.relDir ? relPath.slice(pkg.relDir.length + 1) : relPath)
    const alias = aliasConfigs.get(pkg.dir) ?? null

    for (const imp of result.imports) {
      const ref: Reference = {file: relPath, line: imp.line, column: imp.column, specifier: imp.specifier}
      const kind = classifySpecifier(imp.specifier)
      if (kind.kind === 'relative' || kind.kind === 'builtin' || kind.kind === 'url' || kind.kind === 'subpath-import') continue
      const aliasResult = resolveAlias(alias, imp.specifier)
      if (aliasResult.kind === 'local') continue
      // An alias pattern that also matches a declared package (e.g. "@vue/*" and @vue/repl) is that package.
      const declaredName = kind.kind === 'package' && pkg.declared.has(kind.name)
      if (aliasResult.kind === 'unresolved' && declaredName) continue
      if (aliasResult.kind === 'unresolved') {
        const key = `${pkg.manifest}\0alias\0${imp.specifier}`
        const b = buckets.get(key) ?? {issue: {code: 'ALIAS_UNRESOLVED', manifest: pkg.manifest, package: imp.specifier, registry: 'skipped', reason: `matches "${aliasResult.pattern}" in ${alias?.source} but no file exists`}, refs: [], runtime: false}
        b.refs.push(ref)
        buckets.set(key, b)
        continue
      }
      if (kind.kind === 'nonstandard') {
        warnings.push({code: 'NONSTANDARD_SPECIFIER', file: relPath, line: imp.line, column: imp.column, message: `${relPath}:${imp.line}:${imp.column}: "${imp.specifier}" is not a package import (${kind.reason}); not checked`})
        continue
      }
      const name = kind.name
      if (pkg.name && name === pkg.name) continue
      if (pkg.declared.has(name)) continue
      // `@types/x` covers type-only imports of `x`.
      if (imp.typeOnly && pkg.declared.has(typesPackageFor(name))) continue

      const runtimeUse = !imp.typeOnly && !devFile
      const local = localNames.has(name)
      const lookalike = !local && !name.startsWith('@') ? localLookalike(pkg.dir, name) : null
      if (lookalike) {
        const key = `${pkg.manifest}\0alias\0${imp.specifier}`
        const b = buckets.get(key) ?? {issue: {code: 'ALIAS_UNRESOLVED', manifest: pkg.manifest, package: imp.specifier, registry: 'skipped', reason: `${lookalike} exists locally; probably a bundler alias, so it is not treated as the npm package "${name}"`}, refs: [], runtime: false}
        b.refs.push(ref)
        buckets.set(key, b)
        continue
      }
      const code = local ? 'LOCAL_UNDECLARED' : kind.legacyName ? 'NONSTANDARD_NAME' : 'UNDECLARED'
      const key = `${pkg.manifest}\0pkg\0${name}`
      const b = buckets.get(key) ?? {
        issue: {
          code,
          manifest: pkg.manifest,
          package: name,
          registry: code === 'UNDECLARED' ? 'unchecked' : 'skipped',
          ...(local ? {reason: `local workspace package at ${localNames.get(name)}; add it with your workspace protocol`} : {}),
          ...(!local && rootDeclared(name) ? {reason: 'declared only in the workspace root package.json; root declarations are not inherited by members'} : {}),
          ...(code === 'NONSTANDARD_NAME' ? {reason: 'name is not valid for new npm packages; review manually'} : {}),
        },
        refs: [],
        runtime: false,
      }
      b.refs.push(ref)
      b.runtime ||= runtimeUse
      buckets.set(key, b)
    }
  }

  // Dev-only use of a package declared at the workspace root (shared test tooling) still works after a
  // clean install, so it is reported as a warning instead of an install candidate.
  for (const [key, b] of buckets) {
    if (b.issue.code !== 'UNDECLARED' || b.runtime || !rootDeclared(b.issue.package)) continue
    buckets.delete(key)
    const first = b.refs.sort(compareRefs)[0] as Reference
    warnings.push({
      code: 'ROOT_DEV_DECLARATION',
      file: first.file,
      line: first.line,
      column: first.column,
      message: `${b.issue.manifest}: ${b.issue.package} is used only by tests, configs or types (${b.refs.length} reference${b.refs.length === 1 ? '' : 's'}) and is declared only in the workspace root; add it to devDependencies if this package is tested on its own`,
    })
  }

  const issues: Issue[] = [...buckets.values()].map(b => ({
    ...b.issue,
    section: b.issue.code === 'ALIAS_UNRESOLVED' ? null : ((b.runtime ? 'dependencies' : 'devDependencies') as Section),
    references: b.refs.sort(compareRefs),
  }))
  // Keep the documented key order stable.
  const ordered = issues.map(orderIssue).sort(compareIssues)

  return {
    root,
    projectRoot,
    packages,
    localNames,
    manager,
    issues: ordered,
    warnings: warnings.sort(compareDiagnostics),
    errors: errors.sort(compareDiagnostics),
    fileCount,
  }
}

/** A folder or source file next to the code with the same name as the "package" usually means a bundler alias. */
function localLookalike(pkgDir: string, name: string): string | null {
  for (const base of ['', 'src']) {
    const stem = path.join(pkgDir, base, name)
    if (isDir(stem)) return `${base ? `${base}/` : ''}${name}/`
    for (const ext of SOURCE_EXTENSIONS) if (isFile(`${stem}.${ext}`)) return `${base ? `${base}/` : ''}${name}.${ext}`
  }
  return null
}

export function typesPackageFor(name: string): string {
  return name.startsWith('@') ? `@types/${name.slice(1).replace('/', '__')}` : `@types/${name}`
}

export function orderIssue(i: Issue): Issue {
  const o: Issue = {code: i.code, manifest: i.manifest, package: i.package, section: i.section, registry: i.registry, references: i.references}
  if (i.version !== undefined) o.version = i.version
  if (i.reason !== undefined) o.reason = i.reason
  // references last for readability
  const {references, ...head} = o
  return {...head, references}
}

