import {isBuiltin} from 'node:module'

export type SpecifierKind =
  | {kind: 'relative'}
  | {kind: 'builtin'}
  | {kind: 'url'}
  | {kind: 'subpath-import'}
  | {kind: 'nonstandard'; reason: string}
  | {kind: 'package'; name: string; legacyName: boolean}

const NEW_NAME = /^(?:@[a-z0-9-][a-z0-9-._~]*\/)?[a-z0-9-][a-z0-9-._~]*$/
const LEGACY_NAME = /^(?:@[A-Za-z0-9-][A-Za-z0-9-._~]*\/)?[A-Za-z0-9-][A-Za-z0-9-._~]*$/

/** Package name a bare specifier points at: `lodash/fp` -> `lodash`, `@scope/pkg/x` -> `@scope/pkg`. */
export function packageNameOf(specifier: string): string | null {
  const parts = specifier.split('/')
  if (specifier.startsWith('@')) {
    if (parts.length < 2 || !parts[0] || parts[0] === '@' || !parts[1]) return null
    return `${parts[0]}/${parts[1]}`
  }
  return parts[0] || null
}

export function isValidPackageName(name: string): boolean {
  return name.length <= 214 && NEW_NAME.test(name) && !name.startsWith('.') && !name.startsWith('_')
}

export function classifySpecifier(specifier: string): SpecifierKind {
  if (specifier === '') return {kind: 'nonstandard', reason: 'empty specifier'}
  if (specifier.startsWith('.') || specifier.startsWith('/') || /^[A-Za-z]:[\\/]/.test(specifier) || specifier.startsWith('\\')) {
    return {kind: 'relative'}
  }
  if (specifier.startsWith('#')) return {kind: 'subpath-import'}
  if (specifier.startsWith('node:')) return {kind: 'builtin'}
  if (isBuiltin(specifier)) return {kind: 'builtin'}
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(specifier)) return {kind: 'url'}
  if (specifier.includes('!') || specifier.includes('?') || specifier.includes('\\')) {
    return {kind: 'nonstandard', reason: 'loader or query syntax'}
  }
  const name = packageNameOf(specifier)
  if (!name) return {kind: 'nonstandard', reason: 'not a package name'}
  if (isValidPackageName(name)) return {kind: 'package', name, legacyName: false}
  if (name.length <= 214 && LEGACY_NAME.test(name) && !name.startsWith('.') && !name.startsWith('_')) {
    return {kind: 'package', name, legacyName: true}
  }
  return {kind: 'nonstandard', reason: 'not a valid npm package name'}
}

const DEV_PATH = [
  /(^|\/)__tests__\//,
  /(^|\/)__mocks__\//,
  /(^|\/)tests?\//,
  /(^|\/)e2e\//,
  /(^|\/)(cypress|playwright)\//,
  /\.(test|spec|stories|story|bench)\.[cm]?[jt]sx?$/,
  /(^|\/)[^/]+\.config\.[cm]?[jt]s$/,
  /(^|\/)\.[^/]+rc\.[cm]?[jt]s$/,
]

/** Files whose imports only matter during development (tests, stories, tool configs). */
export function isDevFile(relPath: string): boolean {
  return DEV_PATH.some(re => re.test(relPath))
}
