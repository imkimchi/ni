import ts from 'typescript'

export interface FoundImport {
  specifier: string
  line: number
  column: number
  typeOnly: boolean
}

export interface ComputedImport {
  line: number
  column: number
  kind: 'require' | 'import'
}

export interface ParseError {
  line: number
  column: number
  message: string
}

export interface ImportScan {
  imports: FoundImport[]
  computed: ComputedImport[]
  parseError: ParseError | null
}

export const SOURCE_EXTENSIONS = ['js', 'jsx', 'mjs', 'cjs', 'ts', 'tsx', 'mts', 'cts'] as const

function scriptKind(fileName: string): ts.ScriptKind {
  const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase()
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return ts.ScriptKind.TS
    case 'tsx':
      return ts.ScriptKind.TSX
    case 'jsx':
      return ts.ScriptKind.JSX
    default:
      return ts.ScriptKind.JS
  }
}

function stringValue(node: ts.Node | undefined): string | null {
  if (!node) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  return null
}

function bindsName(name: ts.BindingName | undefined, target: string): boolean {
  if (!name) return false
  if (ts.isIdentifier(name)) return name.text === target
  return name.elements.some(el => !ts.isOmittedExpression(el) && bindsName(el.name, target))
}

function statementsDeclare(statements: ts.NodeArray<ts.Statement>, target: string): boolean {
  for (const st of statements) {
    if (ts.isVariableStatement(st)) {
      if (st.declarationList.declarations.some(d => bindsName(d.name, target))) return true
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === target) {
      return true
    } else if (ts.isImportDeclaration(st) && st.importClause) {
      const clause = st.importClause
      if (clause.name?.text === target) return true
      const nb = clause.namedBindings
      if (nb && ts.isNamespaceImport(nb) && nb.name.text === target) return true
      if (nb && ts.isNamedImports(nb) && nb.elements.some(e => e.name.text === target)) return true
    } else if (ts.isImportEqualsDeclaration(st) && st.name.text === target) {
      return true
    }
  }
  return false
}

/** True when `require` at this call site refers to a local binding rather than the module loader. */
function isShadowed(node: ts.Node, name: string): boolean {
  let current: ts.Node | undefined = node.parent
  while (current) {
    if (ts.isFunctionLike(current)) {
      if (current.parameters.some(p => bindsName(p.name, name))) return true
    }
    if (ts.isCatchClause(current) && current.variableDeclaration && bindsName(current.variableDeclaration.name, name)) {
      return true
    }
    if ((ts.isForStatement(current) || ts.isForOfStatement(current) || ts.isForInStatement(current)) && current.initializer && ts.isVariableDeclarationList(current.initializer)) {
      if (current.initializer.declarations.some(d => bindsName(d.name, name))) return true
    }
    if ((ts.isBlock(current) || ts.isSourceFile(current) || ts.isModuleBlock(current) || ts.isCaseClause(current) || ts.isDefaultClause(current)) && statementsDeclare(current.statements, name)) {
      return true
    }
    current = current.parent
  }
  return false
}

function importIsTypeOnly(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause
  if (!clause) return false
  if (clause.isTypeOnly) return true
  if (clause.name) return false
  const nb = clause.namedBindings
  if (nb && ts.isNamedImports(nb) && nb.elements.length > 0) return nb.elements.every(e => e.isTypeOnly)
  return false
}

function exportIsTypeOnly(node: ts.ExportDeclaration): boolean {
  if (node.isTypeOnly) return true
  const clause = node.exportClause
  if (clause && ts.isNamedExports(clause) && clause.elements.length > 0) return clause.elements.every(e => e.isTypeOnly)
  return false
}

/** Collect static module references from one file. Comments and ordinary strings are never matched. */
export function scanImports(fileName: string, text: string): ImportScan {
  const sf = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind(fileName))
  const imports: FoundImport[] = []
  const computed: ComputedImport[] = []

  const pos = (node: ts.Node) => {
    const lc = sf.getLineAndCharacterOfPosition(node.getStart(sf))
    return {line: lc.line + 1, column: lc.character + 1}
  }
  const add = (lit: ts.Node, specifier: string, typeOnly: boolean) => {
    imports.push({specifier, typeOnly, ...pos(lit)})
  }

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      const s = stringValue(node.moduleSpecifier)
      if (s !== null) add(node.moduleSpecifier, s, importIsTypeOnly(node))
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const s = stringValue(node.moduleSpecifier)
      if (s !== null) add(node.moduleSpecifier, s, exportIsTypeOnly(node))
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const expr = node.moduleReference.expression
      const s = stringValue(expr)
      if (s !== null) add(expr, s, node.isTypeOnly)
    } else if (ts.isImportTypeNode(node)) {
      const arg = node.argument
      if (ts.isLiteralTypeNode(arg)) {
        const s = stringValue(arg.literal)
        if (s !== null) add(arg.literal, s, true)
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression
      const first = node.arguments[0]
      if (callee.kind === ts.SyntaxKind.ImportKeyword) {
        const s = stringValue(first)
        if (s !== null && first) add(first, s, false)
        else if (first) computed.push({kind: 'import', ...pos(first)})
      } else if (ts.isIdentifier(callee) && callee.text === 'require' && node.arguments.length === 1 && !isShadowed(node, 'require')) {
        const s = stringValue(first)
        if (s !== null && first) add(first, s, false)
        else if (first) computed.push({kind: 'require', ...pos(first)})
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)

  const diagnostics = (sf as unknown as {parseDiagnostics?: ts.DiagnosticWithLocation[]}).parseDiagnostics ?? []
  let parseError: ParseError | null = null
  const first = diagnostics[0]
  if (first) {
    const lc = sf.getLineAndCharacterOfPosition(first.start)
    parseError = {
      line: lc.line + 1,
      column: lc.character + 1,
      message: ts.flattenDiagnosticMessageText(first.messageText, ' '),
    }
  }
  return {imports, computed, parseError}
}
