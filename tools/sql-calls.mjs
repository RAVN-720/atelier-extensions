import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ts = require(existsSync(new URL('./typescript.cjs', import.meta.url)) ? './typescript.cjs' : 'typescript')
const hash = value => createHash('sha256').update(value).digest('hex')
export const serverScript = file => /\.[cm]?js$/.test(file) && !/(^|\/)(__tests__|tests?)\/|\.(test|spec)\./.test(file)

// Never evaluate a candidate expression. Only fold literal strings and immutable
// string bindings. Any other argument needs a recording at this particular site.
export function calls(file, source) {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  if (tree.parseDiagnostics.length) throw new Error('Could not parse ' + file)
  const found = []
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const method = ts.isPropertyAccessExpression(callee) ? callee.name.text
        : ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression) ? callee.argumentExpression.text : null
      if (method === 'prepare' || method === 'exec') found.push({ node, method })
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  if (!found.length) return []

  // Resolve identifiers in their own lexical scope, with no host file system,
  // import resolution, tsconfig, or candidate plugins.
  const checker = ts.createProgram([file], { allowJs: true, noLib: true, noResolve: true }, {
    getSourceFile: name => name === file ? tree : undefined,
    getDefaultLibFileName: () => '', getCurrentDirectory: () => '',
    getCanonicalFileName: name => name, useCaseSensitiveFileNames: () => true,
    fileExists: () => false, readFile: () => undefined, getNewLine: () => '\n'
  }).getTypeChecker()
  function initializer(node, constantOnly = true) {
    const decl = checker.getSymbolAtLocation(node)?.valueDeclaration
    if (decl && ts.isVariableDeclaration(decl) && (!constantOnly || decl.parent.flags & ts.NodeFlags.Const)) return decl.initializer
  }
  function regex(node) {
    if (!node) return false
    if (ts.isParenthesizedExpression(node)) return regex(node.expression)
    if (ts.isConditionalExpression(node)) return regex(node.whenTrue) && regex(node.whenFalse)
    return ts.isRegularExpressionLiteral(node) || ts.isNewExpression(node) && node.expression.getText() === 'RegExp'
  }
  function literal(node, depth = 0) {
    if (!node || depth > 12) return
    if (ts.isStringLiteralLike(node)) return node.text
    if (ts.isIdentifier(node)) return literal(initializer(node), depth + 1)
    if (ts.isParenthesizedExpression(node)) return literal(node.expression, depth + 1)
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const a = literal(node.left, depth + 1), b = literal(node.right, depth + 1)
      if (a !== undefined && b !== undefined) return a + b
    }
    if (ts.isTemplateExpression(node)) {
      let text = node.head.text
      for (const span of node.templateSpans) {
        const part = literal(span.expression, depth + 1)
        if (part === undefined) return
        text += part + span.literal.text
      }
      return text
    }
  }
  const sites = []
  const occurrences = new Map()
  for (const { node, method } of found) {
    const receiver = node.expression.expression
    if (method === 'exec' && regex(ts.isIdentifier(receiver) ? initializer(receiver, false) : receiver)) continue
    const offset = node.getStart()
    const line = tree.getLineAndCharacterOfPosition(offset).line + 1
    const argument = node.arguments[0]
    const identity = JSON.stringify([file, node.getText()])
    const occurrence = occurrences.get(identity) ?? 0
    occurrences.set(identity, occurrence + 1)
    sites.push({ argument, offset, line, key: hash(identity + occurrence), text: literal(argument) })
  }
  return sites
}
