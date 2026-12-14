import {readFileSync} from 'node:fs'
import path from 'node:path'
import fg from 'fast-glob'
import {parse as parseYaml} from 'yaml'
import {isDir, isFile, isInside, isRecord, readJson, rel} from './fsutil.js'
import type {ErrorEntry, PackageInfo, Section} from './types.js'

export const DEFAULT_IGNORES = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/build/**',
  '**/coverage/**',
  '**/.next/**',
  '**/.yarn/**',
  '**/.pnpm-store/**',
]

const DEP_SECTIONS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

export interface Manifest {
  dir: string
  name: string | null
  declared: PackageInfo['declared']
  workspacePatterns: string[] | null
  raw: Record<string, unknown>
}

export type ManifestResult = {ok: true; manifest: Manifest} | {ok: false; error: ErrorEntry}

export function readManifest(dir: string, base: string): ManifestResult {
  const file = path.join(dir, 'package.json')
  const relFile = rel(base, file)
  const json = readJson(file)
  if (!json.ok) {
    return {ok: false, error: {code: 'MANIFEST_PARSE_ERROR', file: relFile, message: `${relFile}: ${json.message}`}}
  }
  if (!isRecord(json.value)) {
    return {ok: false, error: {code: 'MANIFEST_PARSE_ERROR', file: relFile, message: `${relFile}: package.json must be an object`}}
  }
  const raw = json.value
  const declared: PackageInfo['declared'] = new Map()
  // Later sections never overwrite earlier ones, so runtime wins over dev for reporting.
  for (const section of DEP_SECTIONS) {
    const deps = raw[section]
    if (deps === undefined) continue
    if (!isRecord(deps)) {
      return {ok: false, error: {code: 'MANIFEST_PARSE_ERROR', file: relFile, message: `${relFile}: "${section}" must be an object`}}
    }
    for (const name of Object.keys(deps)) if (!declared.has(name)) declared.set(name, section as Section)
  }
  let workspacePatterns: string[] | null = null
  const ws = raw.workspaces
  if (Array.isArray(ws)) workspacePatterns = ws.filter((p): p is string => typeof p === 'string')
  else if (isRecord(ws) && Array.isArray(ws.packages)) workspacePatterns = ws.packages.filter((p): p is string => typeof p === 'string')
  return {
    ok: true,
    manifest: {dir, name: typeof raw.name === 'string' ? raw.name : null, declared, workspacePatterns, raw},
  }
}

export type PatternResult = {ok: true; patterns: string[] | null; source: string | null} | {ok: false; error: ErrorEntry}

/** Workspace patterns declared at `dir`: pnpm-workspace.yaml wins over package.json "workspaces". */
export function workspacePatternsAt(dir: string, base: string, manifest: Manifest | null): PatternResult {
  const yamlFile = path.join(dir, 'pnpm-workspace.yaml')
  if (isFile(yamlFile)) {
    const relFile = rel(base, yamlFile)
    let doc: unknown
    try {
      // Parsed as plain data: no custom tags, no merge keys executed as code.
      doc = parseYaml(readFileSync(yamlFile, 'utf8'), {schema: 'core', merge: false})
    } catch (error) {
      return {ok: false, error: {code: 'WORKSPACE_CONFIG_ERROR', file: relFile, message: `${relFile}: invalid YAML: ${(error as Error).message.split('\n')[0]}`}}
    }
    if (doc === null || doc === undefined) return {ok: true, patterns: [], source: relFile}
    if (!isRecord(doc)) {
      return {ok: false, error: {code: 'WORKSPACE_CONFIG_ERROR', file: relFile, message: `${relFile}: expected a mapping`}}
    }
    const pk = doc.packages
    if (pk === undefined) return {ok: true, patterns: [], source: relFile}
    if (!Array.isArray(pk) || pk.some(p => typeof p !== 'string')) {
      return {ok: false, error: {code: 'WORKSPACE_CONFIG_ERROR', file: relFile, message: `${relFile}: "packages" must be a list of strings`}}
    }
    return {ok: true, patterns: pk as string[], source: relFile}
  }
  if (manifest?.workspacePatterns) return {ok: true, patterns: manifest.workspacePatterns, source: rel(base, path.join(dir, 'package.json'))}
  return {ok: true, patterns: null, source: null}
}

/** Directories (absolute) matched by workspace patterns that contain a package.json. */
export function expandWorkspaces(root: string, patterns: string[]): string[] {
  const include: string[] = []
  const exclude: string[] = []
  for (const raw of patterns) {
    const negated = raw.startsWith('!')
    let p = (negated ? raw.slice(1) : raw).trim().replace(/^\.\//, '').replace(/\/+$/, '')
    if (p === '' || p === '.') continue
    if (path.isAbsolute(p) || p.split('/').includes('..')) continue
    ;(negated ? exclude : include).push(p)
  }
  if (include.length === 0) return []
  const dirs = fg.sync(include, {
    cwd: root,
    onlyDirectories: true,
    followSymbolicLinks: false,
    ignore: [...DEFAULT_IGNORES, ...exclude, ...exclude.map(e => `${e}/**`)],
    dot: false,
    unique: true,
  })
  return dirs
    .map(d => path.join(root, d))
    .filter(d => isFile(path.join(d, 'package.json')))
    .sort()
}

export interface WorkspaceRoot {
  dir: string
  manifest: Manifest | null
  members: string[]
}

export type WorkspaceRootResult = {ok: true; root: WorkspaceRoot | null} | {ok: false; error: ErrorEntry}

/**
 * Find the workspace root that lists `pkgDir` as a member (or `pkgDir` itself when it declares workspaces).
 * Stops at the repository root (a directory containing .git) or the filesystem root.
 */
export function findWorkspaceRoot(pkgDir: string, base: string): WorkspaceRootResult {
  let dir = pkgDir
  for (;;) {
    const hasManifest = isFile(path.join(dir, 'package.json'))
    const hasPnpm = isFile(path.join(dir, 'pnpm-workspace.yaml'))
    if (hasManifest || hasPnpm) {
      let manifest: Manifest | null = null
      if (hasManifest) {
        const m = readManifest(dir, base)
        if (!m.ok) {
          if (dir === pkgDir) return {ok: false, error: m.error}
        } else {
          manifest = m.manifest
        }
      }
      const pat = workspacePatternsAt(dir, base, manifest)
      if (!pat.ok) return {ok: false, error: pat.error}
      if (pat.patterns !== null) {
        const members = expandWorkspaces(dir, pat.patterns)
        if (dir === pkgDir || members.includes(pkgDir)) return {ok: true, root: {dir, manifest, members}}
      }
    }
    if (dir !== pkgDir && isDir(path.join(dir, '.git'))) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return {ok: true, root: null}
}

export function toPackageInfo(manifest: Manifest, scanRoot: string, isWorkspaceRoot: boolean): PackageInfo {
  const relDir = rel(scanRoot, manifest.dir)
  return {
    dir: manifest.dir,
    manifest: relDir === '.' ? 'package.json' : `${relDir}/package.json`,
    relDir: relDir === '.' ? '' : relDir,
    name: manifest.name,
    declared: manifest.declared,
    isWorkspaceRoot,
  }
}

/** Every package.json directory below `dir`, excluding default-ignored folders and symlinks. */
export function nestedManifestDirs(dir: string): string[] {
  return fg
    .sync('**/package.json', {cwd: dir, ignore: DEFAULT_IGNORES, followSymbolicLinks: false, onlyFiles: true, dot: false})
    .map(f => path.join(dir, path.dirname(f)))
    .filter(d => d !== dir && isInside(dir, d))
}
