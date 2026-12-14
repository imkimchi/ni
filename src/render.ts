import {displayCommand} from './plan.js'
import type {Issue, Report} from './types.js'

export function exitCodeFor(errors: unknown[], issues: unknown[]): 0 | 1 | 2 {
  return errors.length ? 2 : issues.length ? 1 : 0
}

export function renderJson(report: Report): string {
  return `${JSON.stringify(report, null, 2)}\n`
}

interface Style {
  bold(s: string): string
  dim(s: string): string
  red(s: string): string
  yellow(s: string): string
  green(s: string): string
}

export function makeStyle(color: boolean): Style {
  const wrap = (open: number, close: number) => (s: string) => (color ? `\u001B[${open}m${s}\u001B[${close}m` : s)
  return {bold: wrap(1, 22), dim: wrap(2, 22), red: wrap(31, 39), yellow: wrap(33, 39), green: wrap(32, 39)}
}

function describe(issue: Issue): string {
  switch (issue.code) {
    case 'UNDECLARED': {
      const where = issue.section === 'devDependencies' ? 'devDependencies (only used by tests, configs or types)' : 'dependencies'
      return `not declared; suggest ${where}`
    }
    case 'LOCAL_UNDECLARED':
      return 'local workspace package not declared; add it yourself with your workspace protocol'
    case 'ALIAS_UNRESOLVED':
      return 'path alias with no matching file; review manually'
    case 'NONSTANDARD_NAME':
      return 'not declared; legacy package name, review manually'
  }
}

function registryNote(issue: Issue): string {
  switch (issue.registry) {
    case 'found':
      return `registry: found, latest ${issue.version}`
    case 'not_found':
      return `registry: not found${issue.reason ? ` (${issue.reason})` : ''}`
    case 'unknown':
      return `registry: unknown${issue.reason ? ` (${issue.reason})` : ''}`
    default:
      return ''
  }
}

export interface TextExtras {
  command: 'check' | 'fix'
  fileCount?: number
  hint?: string | null
  heading?: string
}

export function renderText(report: Report, color: boolean, extras: TextExtras): string {
  const s = makeStyle(color)
  const out: string[] = []
  const head = [`bni ${extras.command}`, report.manager ?? 'manager unknown']
  if (extras.fileCount !== undefined) head.push(`${extras.fileCount} file${extras.fileCount === 1 ? '' : 's'}`)
  out.push(s.bold(head.join(' · ')))
  if (extras.heading) out.push(extras.heading)

  let manifest = ''
  for (const issue of report.issues) {
    if (issue.manifest !== manifest) {
      manifest = issue.manifest
      out.push('', s.bold(manifest))
    }
    const mark = issue.code === 'UNDECLARED' ? s.red('✖') : s.yellow('?')
    out.push(`  ${mark} ${s.bold(issue.package)}  ${describe(issue)}`)
    const note = registryNote(issue)
    if (note) out.push(`      ${s.dim(note)}`)
    if (issue.reason && issue.registry !== 'not_found' && issue.registry !== 'unknown') out.push(`      ${s.dim(issue.reason)}`)
    for (const ref of issue.references) out.push(`      ${s.dim(`${ref.file}:${ref.line}:${ref.column}`)}  ${ref.specifier}`)
  }

  if (report.actions.length) {
    out.push('', s.bold('Actions'))
    for (const a of report.actions) {
      out.push(`  [${a.status}] ${a.manifest}`)
      if (a.argv.length) out.push(`      $ ${displayCommand(a)}`)
      if (a.note) out.push(`      ${s.dim(a.note)}`)
    }
  }
  if (report.warnings.length) {
    out.push('', s.bold('Warnings'))
    for (const w of report.warnings) out.push(`  ${s.yellow('!')} ${w.message}`)
  }
  if (report.errors.length) {
    out.push('', s.bold('Errors'))
    for (const e of report.errors) out.push(`  ${s.red('✖')} ${e.code}: ${e.message}`)
  }

  out.push('')
  const undeclared = report.issues.filter(i => i.code === 'UNDECLARED').length
  const manual = report.issues.length - undeclared
  if (report.errors.length) {
    out.push(s.red('Analysis incomplete or a step failed; see errors above.'))
  } else if (report.issues.length === 0) {
    out.push(s.green('No undeclared dependencies.'))
  } else {
    const manifests = new Set(report.issues.map(i => i.manifest)).size
    const parts = []
    if (undeclared) parts.push(`${undeclared} undeclared dependenc${undeclared === 1 ? 'y' : 'ies'}`)
    if (manual) parts.push(`${manual} item${manual === 1 ? '' : 's'} to review manually`)
    out.push(`${parts.join(', ')} in ${manifests} manifest${manifests === 1 ? '' : 's'}.`)
  }
  if (extras.hint) out.push(s.dim(extras.hint))
  return `${out.join('\n')}\n`
}
