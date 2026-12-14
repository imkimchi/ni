import {readFileSync} from 'node:fs'
import path from 'node:path'
import type {RegistryStatus} from './types.js'

export const PUBLIC_REGISTRY = 'https://registry.npmjs.org/'
export const REQUEST_TIMEOUT_MS = 5000
export const MAX_CONCURRENCY = 4

export type FetchLike = (url: string, init: {headers: Record<string, string>; signal: AbortSignal}) => Promise<{
  status: number
  json(): Promise<unknown>
}>

export interface LookupResult {
  status: Exclude<RegistryStatus, 'unchecked'>
  version?: string
  reason?: string
}

const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/

function packumentUrl(base: string, name: string): string {
  const b = base.endsWith('/') ? base : `${base}/`
  return b + name.replace('/', '%2f')
}

export async function lookupOne(fetchImpl: FetchLike, base: string, name: string, timeoutMs = REQUEST_TIMEOUT_MS): Promise<LookupResult> {
  // A referenced timer (unlike AbortSignal.timeout) keeps the process alive until the deadline.
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  let res
  try {
    res = await fetchImpl(packumentUrl(base, name), {
      headers: {accept: 'application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8'},
      signal: controller.signal,
    })
  } catch {
    return {status: 'unknown', reason: timedOut ? `timed out after ${timeoutMs / 1000}s` : 'network error'}
  } finally {
    clearTimeout(timer)
  }
  if (res.status === 404) return {status: 'not_found', reason: `not published on ${new URL(base).host}`}
  if (res.status === 401 || res.status === 403) return {status: 'unknown', reason: `registry answered ${res.status} (authentication)`}
  if (res.status === 429) return {status: 'unknown', reason: 'registry rate limit (429)'}
  if (res.status !== 200) return {status: 'unknown', reason: `registry answered ${res.status}`}
  let body: unknown
  try {
    body = await res.json()
  } catch {
    return {status: 'unknown', reason: 'invalid registry response'}
  }
  const doc = body as {name?: unknown; 'dist-tags'?: {latest?: unknown}; versions?: Record<string, unknown>}
  const latest = doc?.['dist-tags']?.latest
  if (doc?.name !== name || typeof latest !== 'string' || !SEMVER.test(latest) || !doc.versions || !(latest in doc.versions)) {
    return {status: 'unknown', reason: 'registry response has no valid name and latest version'}
  }
  return {status: 'found', version: latest}
}

/** One request per name, at most MAX_CONCURRENCY at a time. */
export async function lookupMany(fetchImpl: FetchLike, base: string, names: string[], timeoutMs = REQUEST_TIMEOUT_MS): Promise<Map<string, LookupResult>> {
  const unique = [...new Set(names)].sort()
  const out = new Map<string, LookupResult>()
  let next = 0
  const worker = async () => {
    while (next < unique.length) {
      const name = unique[next++] as string
      out.set(name, await lookupOne(fetchImpl, base, name, timeoutMs))
    }
  }
  await Promise.all(Array.from({length: Math.min(MAX_CONCURRENCY, unique.length)}, worker))
  return out
}

export interface RegistryConfig {
  /** Registry used for packages without a scoped override, as configured by npm config. */
  registry: string
  /** Scopes that npm config routes to another registry (e.g. "@acme"). */
  privateScopes: Set<string>
  /** Source of a non-default registry setting, for messages. */
  source: string | null
}

function parseNpmrc(text: string): Map<string, string> {
  const out = new Map<string, string>()
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const eq = line.indexOf('=')
    if (eq < 0) continue
    const key = line.slice(0, eq).trim()
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '')
    // Only registry routing keys are kept; auth values are never read into memory beyond this loop.
    if (key === 'registry' || /^@[^:]+:registry$/.test(key)) out.set(key, value)
  }
  return out
}

/** Read registry routing from env and .npmrc files (project dirs first, then user). Tokens are ignored. */
export function readRegistryConfig(dirs: string[], home: string | null, env: Record<string, string | undefined>): RegistryConfig {
  const files = [...dirs.map(d => path.join(d, '.npmrc')), ...(home ? [path.join(home, '.npmrc')] : [])]
  let registry: string | null = null
  let source: string | null = null
  const privateScopes = new Set<string>()
  const envRegistry = env.npm_config_registry ?? env.NPM_CONFIG_REGISTRY
  if (envRegistry) {
    registry = envRegistry
    source = 'npm_config_registry'
  }
  for (const [i, file] of files.entries()) {
    let text: string
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    const conf = parseNpmrc(text)
    for (const key of conf.keys()) if (key.startsWith('@')) privateScopes.add(key.slice(0, key.indexOf(':')))
    const r = conf.get('registry')
    if (r && registry === null) {
      registry = r
      source = home && i === files.length - 1 ? '~/.npmrc' : '.npmrc'
    }
  }
  return {registry: registry ?? PUBLIC_REGISTRY, privateScopes, source}
}

function sameRegistry(a: string, b: string): boolean {
  try {
    const ua = new URL(a)
    const ub = new URL(b)
    return ua.host === ub.host && ua.pathname.replace(/\/+$/, '') === ub.pathname.replace(/\/+$/, '')
  } catch {
    return false
  }
}

/**
 * Why a name must not be sent to the public registry, or null when it may be.
 * Private registries, scopes routed elsewhere, and scopes shared with local workspace packages are skipped.
 */
export function skipReason(name: string, config: RegistryConfig, publicBase: string, localScopes: Set<string>): string | null {
  if (!sameRegistry(config.registry, publicBase)) {
    return `a custom registry is configured (${config.source ?? 'npm config'}); private registries are not queried`
  }
  if (name.startsWith('@')) {
    const scope = name.slice(0, name.indexOf('/'))
    if (config.privateScopes.has(scope)) return `${scope} is routed to a private registry in .npmrc`
    if (localScopes.has(scope)) return `${scope} is also used by local workspace packages; it may be internal`
  }
  return null
}
