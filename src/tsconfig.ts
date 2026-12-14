import path from 'node:path'
import ts from 'typescript'
import {isDir, isFile, isInside, isRecord, rel} from './fsutil.js'
import type {ErrorEntry, Warning} from './types.js'

interface PathRule {
  pattern: string
  prefix: string
  suffix: string
  wildcard: boolean
  targets: string[]
}

export interface AliasConfig {
  /** Config file, relative to the scan folder, for messages. */
  source: string
  baseUrl: string | null
  rules: PathRule[]
}

export type AliasResolution = {kind: 'local'} | {kind: 'unresolved'; pattern: string} | {kind: 'none'}

const CONFIG_NAMES = ['tsconfig.json', 'jsconfig.json']
const RESOLVE_EXT = ['', '.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json', '.vue', '.svelte', '.css', '.scss']
const INDEX = ['index.ts', 'index.tsx', 'index.d.ts', 'index.js', 'index.jsx', 'index.mjs', 'index.cjs']

function exists(candidate: string): boolean {
  for (const ext of RESOLVE_EXT) if (isFile(candidate + ext)) return true
  // TS ESM style: import './x.js' that maps to x.ts
  const m = /\.(m|c)?jsx?$/.exec(candidate)
  if (m) {
    const stem = candidate.slice(0, -m[0].length)
    for (const ext of ['.ts', '.tsx', '.mts', '.cts']) if (isFile(stem + ext)) return true
  }
  if (isDir(candidate)) {
    if (isFile(path.join(candidate, 'package.json'))) return true
    for (const idx of INDEX) if (isFile(path.join(candidate, idx))) return true
  }
  return false
}

interface Loaded {
  baseUrl?: string
  paths?: {dir: string; map: Record<string, unknown>}
}

type LoadResult = {ok: true; value: Loaded} | {ok: false; error: ErrorEntry}

function load(file: string, scanRoot: string, warnings: Warning[], seen: Set<string>): LoadResult {
  const relFile = rel(scanRoot, file)
  if (seen.has(file)) return {ok: false, error: {code: 'CONFIG_PARSE_ERROR', file: relFile, message: `${relFile}: circular "extends"`}}
  seen.add(file)
  // TypeScript expects forward slashes in file names, including on Windows.
  const read = ts.readConfigFile(file.split(path.sep).join('/'), ts.sys.readFile)
  if (read.error || !isRecord(read.config)) {
    const msg = read.error ? ts.flattenDiagnosticMessageText(read.error.messageText, ' ') : 'expected an object'
    return {ok: false, error: {code: 'CONFIG_PARSE_ERROR', file: relFile, message: `${relFile}: ${msg.replace(file, relFile)}`}}
  }
  const config = read.config
  const dir = path.dirname(file)
  let result: Loaded = {}
  const ext = config.extends
  const parents = typeof ext === 'string' ? [ext] : Array.isArray(ext) ? ext.filter((e): e is string => typeof e === 'string') : []
  for (const parent of parents) {
    if (parent.startsWith('.') || path.isAbsolute(parent)) {
      let target = path.resolve(dir, parent)
      if (!isFile(target) && isFile(`${target}.json`)) target = `${target}.json`
      if (!isFile(target)) {
        return {ok: false, error: {code: 'CONFIG_PARSE_ERROR', file: relFile, message: `${relFile}: "extends" target ${parent} not found`}}
      }
      const loaded = load(target, scanRoot, warnings, seen)
      if (!loaded.ok) return loaded
      result = {...result, ...loaded.value}
    } else {
      warnings.push({
        code: 'TSCONFIG_EXTENDS_EXTERNAL',
        file: relFile,
        message: `${relFile}: "extends": "${parent}" is a package and was not loaded; its paths are ignored`,
      })
    }
  }
  const co = config.compilerOptions
  if (isRecord(co)) {
    if (typeof co.baseUrl === 'string') result.baseUrl = path.resolve(dir, co.baseUrl)
    if (isRecord(co.paths)) result.paths = {dir, map: co.paths}
  }
  return {ok: true, value: result}
}

export type AliasLoadResult = {ok: true; config: AliasConfig | null} | {ok: false; error: ErrorEntry}

/** Load the nearest tsconfig/jsconfig for a package, searching upward but never above `limit`. */
export function loadAliasConfig(pkgDir: string, limit: string, scanRoot: string, warnings: Warning[]): AliasLoadResult {
  let dir = pkgDir
  for (;;) {
    for (const name of CONFIG_NAMES) {
      const file = path.join(dir, name)
      if (!isFile(file)) continue
      const loaded = load(file, scanRoot, warnings, new Set())
      if (!loaded.ok) return loaded
      const {baseUrl, paths} = loaded.value
      const pathsBase = baseUrl ?? paths?.dir ?? dir
      const rules: PathRule[] = []
      for (const [pattern, targets] of Object.entries(paths?.map ?? {})) {
        if (!Array.isArray(targets)) continue
        const star = pattern.indexOf('*')
        rules.push({
          pattern,
          wildcard: star >= 0,
          prefix: star >= 0 ? pattern.slice(0, star) : pattern,
          suffix: star >= 0 ? pattern.slice(star + 1) : '',
          targets: targets.filter((t): t is string => typeof t === 'string').map(t => path.resolve(pathsBase, t)),
        })
      }
      // Longest prefix first, like TypeScript.
      rules.sort((a, b) => b.prefix.length - a.prefix.length)
      return {ok: true, config: {source: rel(scanRoot, file), baseUrl: baseUrl ?? null, rules}}
    }
    if (dir === limit || !isInside(limit, dir)) break
    const parent = path.dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return {ok: true, config: null}
}

export function resolveAlias(config: AliasConfig | null, specifier: string): AliasResolution {
  if (!config) return {kind: 'none'}
  for (const rule of config.rules) {
    let captured: string
    if (rule.wildcard) {
      if (!specifier.startsWith(rule.prefix) || !specifier.endsWith(rule.suffix)) continue
      if (specifier.length < rule.prefix.length + rule.suffix.length) continue
      captured = specifier.slice(rule.prefix.length, specifier.length - rule.suffix.length)
    } else {
      if (specifier !== rule.pattern) continue
      captured = ''
    }
    const candidates = rule.targets.map(t => t.replace('*', captured))
    if (candidates.some(c => exists(c))) return {kind: 'local'}
    // Catch-all "*" or mappings into node_modules are package lookups, not local aliases.
    const intoModules = rule.targets.some(t => t.split(path.sep).includes('node_modules'))
    if (rule.pattern === '*' || intoModules) break
    return {kind: 'unresolved', pattern: rule.pattern}
  }
  if (config.baseUrl && exists(path.join(config.baseUrl, specifier))) return {kind: 'local'}
  return {kind: 'none'}
}
