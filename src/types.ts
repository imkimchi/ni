export type ManagerName = 'npm' | 'pnpm' | 'yarn' | 'bun'

export type Section = 'dependencies' | 'devDependencies'

export type RegistryStatus = 'unchecked' | 'found' | 'not_found' | 'unknown' | 'skipped'

export type IssueCode = 'UNDECLARED' | 'LOCAL_UNDECLARED' | 'ALIAS_UNRESOLVED' | 'NONSTANDARD_NAME'

export type WarningCode =
  | 'COMPUTED_IMPORT'
  | 'NONSTANDARD_SPECIFIER'
  | 'NESTED_PACKAGE_SKIPPED'
  | 'SYMLINK_SKIPPED'
  | 'TSCONFIG_EXTENDS_EXTERNAL'
  | 'MANAGER_UNDETERMINED'
  | 'MANAGER_CONFLICT'
  | 'REGISTRY_SKIPPED'
  | 'REGISTRY_NOT_FOUND'
  | 'ROOT_DEV_DECLARATION'

export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'MANIFEST_NOT_FOUND'
  | 'MANIFEST_PARSE_ERROR'
  | 'WORKSPACE_CONFIG_ERROR'
  | 'DUPLICATE_WORKSPACE_NAME'
  | 'CONFIG_PARSE_ERROR'
  | 'FILE_READ_ERROR'
  | 'SOURCE_PARSE_ERROR'
  | 'MANAGER_CONFLICT'
  | 'MANAGER_UNKNOWN'
  | 'MANAGER_UNSUPPORTED'
  | 'MANAGER_NOT_FOUND'
  | 'PLATFORM_UNSUPPORTED'
  | 'WORKSPACE_REQUIRED'
  | 'SELECTION_MISMATCH'
  | 'MIXED_SECTIONS'
  | 'CONFIRMATION_REQUIRED'
  | 'REGISTRY_UNKNOWN'
  | 'REGISTRY_NOT_FOUND'
  | 'REGISTRY_SKIPPED'
  | 'TARGET_CHANGED'
  | 'INSTALL_FAILED'
  | 'POST_INSTALL_MISMATCH'
  | 'INTERNAL_ERROR'

export interface Reference {
  file: string
  line: number
  column: number
  specifier: string
}

export interface Issue {
  code: IssueCode
  manifest: string
  package: string
  section: Section | null
  registry: RegistryStatus
  version?: string
  reason?: string
  references: Reference[]
}

export interface Diagnostic<C extends string> {
  code: C
  message: string
  file?: string
  line?: number
  column?: number
}

export type Warning = Diagnostic<WarningCode>
export type ErrorEntry = Diagnostic<ErrorCode>

export type ActionStatus = 'planned' | 'applied' | 'failed' | 'skipped'

export interface Action {
  manifest: string
  manager: ManagerName
  cwd: string
  argv: string[]
  status: ActionStatus
  note?: string
}

export interface Report {
  schemaVersion: 1
  manager: ManagerName | null
  issues: Issue[]
  warnings: Warning[]
  errors: ErrorEntry[]
  actions: Action[]
  exitCode: 0 | 1 | 2
}

/** Internal view of one package that is part of the scan. */
export interface PackageInfo {
  /** Absolute real path of the package directory. */
  dir: string
  /** POSIX path of the manifest relative to the scan folder. */
  manifest: string
  /** POSIX path of the package directory relative to the scan folder ('' for the scan folder itself). */
  relDir: string
  name: string | null
  declared: Map<string, Section | 'peerDependencies' | 'optionalDependencies'>
  isWorkspaceRoot: boolean
}

export interface ManagerInfo {
  name: ManagerName | null
  /** Why the manager is undetermined or conflicting; absent when determined cleanly. */
  problem?: {code: 'MANAGER_CONFLICT' | 'MANAGER_UNKNOWN'; message: string}
  lockfiles: string[]
}

/** Full scan result. Absolute paths live only here, never in the rendered report. */
export interface ScanResult {
  root: string
  /** Workspace root (or the package itself when standalone), absolute. */
  projectRoot: string
  packages: PackageInfo[]
  localNames: Map<string, string>
  manager: ManagerInfo
  issues: Issue[]
  warnings: Warning[]
  errors: ErrorEntry[]
  fileCount: number
}
