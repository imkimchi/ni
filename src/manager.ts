import path from 'node:path'
import {isFile} from './fsutil.js'
import type {ManagerInfo, ManagerName} from './types.js'

export const LOCKFILES: ReadonlyArray<[string, ManagerName]> = [
  ['package-lock.json', 'npm'],
  ['npm-shrinkwrap.json', 'npm'],
  ['pnpm-lock.yaml', 'pnpm'],
  ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'],
  ['bun.lockb', 'bun'],
]

export const MANAGERS: readonly ManagerName[] = ['npm', 'pnpm', 'yarn', 'bun']

export function isManagerName(v: string): v is ManagerName {
  return (MANAGERS as readonly string[]).includes(v)
}

/**
 * Determine the package manager from the "packageManager" field and root lockfiles.
 * `override` (from --pm) may only fill in missing information; it never wins over evidence.
 */
export function detectManager(root: string, packageManagerField: unknown, override: ManagerName | null): ManagerInfo {
  const lockfiles = LOCKFILES.filter(([file]) => isFile(path.join(root, file)))
  const fromLock = [...new Set(lockfiles.map(([, m]) => m))]
  let fromField: ManagerName | null = null
  let fieldProblem: string | null = null
  if (typeof packageManagerField === 'string' && packageManagerField.trim() !== '') {
    const name = packageManagerField.split('@')[0] ?? ''
    if (isManagerName(name)) fromField = name
    else fieldProblem = `"packageManager": "${packageManagerField}" is not npm, pnpm, Yarn or Bun`
  }
  const lockNames = lockfiles.map(([f]) => f)
  if (fieldProblem) return {name: null, lockfiles: lockNames, problem: {code: 'MANAGER_UNKNOWN', message: fieldProblem}}
  const evidence = new Set<ManagerName>(fromLock)
  if (fromField) evidence.add(fromField)
  if (evidence.size > 1) {
    const parts = []
    if (fromField) parts.push(`"packageManager" says ${fromField}`)
    if (lockNames.length) parts.push(`lockfiles: ${lockNames.join(', ')}`)
    return {name: null, lockfiles: lockNames, problem: {code: 'MANAGER_CONFLICT', message: `conflicting package manager evidence (${parts.join('; ')})`}}
  }
  const detected = [...evidence][0] ?? null
  if (detected) {
    if (override && override !== detected) {
      return {
        name: null,
        lockfiles: lockNames,
        problem: {code: 'MANAGER_CONFLICT', message: `--pm ${override} conflicts with the detected manager ${detected}; --pm only fills in missing information`},
      }
    }
    return {name: detected, lockfiles: lockNames}
  }
  if (override) return {name: override, lockfiles: lockNames}
  return {
    name: null,
    lockfiles: lockNames,
    problem: {code: 'MANAGER_UNKNOWN', message: 'no "packageManager" field or lockfile found; pass --pm npm|pnpm|yarn|bun'},
  }
}
