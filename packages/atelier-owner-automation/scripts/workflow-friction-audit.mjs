#!/usr/bin/env node
// Bounded, model-free evidence sampling. Only the local checkpoint is written.
import { createHash } from 'node:crypto'
import { readFile, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Same request shape as core's `npm run call`: ATELIER_DAEMON_URL, then ATELIER_URL,
// then the loopback default; bearer token and the agent-run marker as other daemon clients send them.
function buildRequest(path, input, env = process.env) {
  const base = (env.ATELIER_DAEMON_URL || env.ATELIER_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '')
  const agentRun = env.ATELIER_EXECUTION_KIND || env.ATELIER_TASK_ID || env.ATELIER_CONVERSATION_ID ? { 'x-atelier-agent-run': '1' } : {}
  const headers = { 'content-type': 'application/json', ...agentRun, ...(env.ATELIER_TOKEN ? { authorization: `Bearer ${env.ATELIER_TOKEN}` } : {}) }
  return { url: `${base}/call`, init: { method: 'POST', headers, body: JSON.stringify({ path, input }) } }
}

const DAY = 86_400_000
const SCHEMA_VERSION = 1
// Bump when detourSteps or summarize change what they derive: cached detours are re-read.
const DETOUR_VERSION = 2
const DERIVED = ['detour', 'steps', 'stepsDropped', 'stepsOverflow']
// Invocation failures are friction even when the command normally runs product checks.
const NPM_INVOCATION_FAILURE = /^(?:npm (?:ERR!|error)\s+(?:Missing script\b|unknown[- ](?:option|argument)\b)|(?:CACError:|(?:npm (?:ERR!|error)\s+)?(?:error:|Error:))\s*unknown[- ](?:option|argument)\b)/im
const RULES = [
  ['invocation-contract', NPM_INVOCATION_FAILURE, 'step-reference'],
  ['command-syntax', /^(?:\w*SyntaxError:|[^\n]{0,120}: syntax error near|[^\n]{0,120}: unexpected EOF while looking for matching)/im, 'script'],
  ['invocation-contract', /^(?:usage: |[^\n]{0,80}error: (?:unrecognized arguments|argument [^\n]+: (?:invalid|expected))|(?:Error: )?Unknown (?:procedure|option|field|argument))/im, 'step-reference'],
  ['local-dependency', /^(?:ModuleNotFoundError:|Error: Cannot find module|(?:zsh|bash):[^\n]*command not found|(?:rg|sed|cat|nl|python[0-9.]*):[^\n]*No such file or directory)/im, 'preflight'],
  ['permission-or-credential', /^(?:(?:Error: )?(?:unauthorized|forbidden|authentication failed)|[^\n]{0,120}: Permission denied|HTTP[^\n]{0,40} (?:401|403)\b)/im, 'investigate-environment'],
  ['provider-or-resource', /^(?:(?:Error: )?(?:rate limit exceeded|quota exceeded|model overloaded|out of memory|RESOURCE QUEUED|ENOSPC|ECONNREFUSED)|\w*(?:TimeoutError|ConnectionRefusedError):)/im, 'investigate-environment']
]
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function flatten(messages) {
  return messages.flatMap(message => [message, ...flatten(message.children ?? [])])
}

/** Runtime lifecycle events share one executionId; count its final failure once. */
export function failureSignals(messages) {
  const latest = new Map()
  for (const message of flatten(messages)) {
    if (!['command', 'tool', 'error'].includes(message.kind)) continue
    const key = message.executionId ?? message.id
    // Claude results carry no command text; preserve it only in memory for matching.
    const previous = latest.get(key)
    latest.set(key, { ...message, text: `${previous?.text ?? ''}\n${message.text ?? ''}` })
  }
  return [...latest.entries()].flatMap(([executionId, message]) => {
    if (message.pending || !(message.kind === 'error' || (message.exitCode ?? 0) > 0)) return []
    // A failed search can print source containing error names. Match diagnostic
    // lines in its result, never the search expression or echoed command.
    const diagnostic = message.kind === 'error' ? `${message.output ?? ''}\n${message.text ?? ''}` : message.output ?? ''
    const rule = RULES.find(([, pattern]) => pattern.test(diagnostic))
    return rule ? [{ executionId, messageId: message.id, category: rule[0], remedy: rule[2] }] : []
  })
}

const MAX_STEPS = 2000
const SECRETISH = /(?:sk|pk|rk)[-_][A-Za-z0-9]{8,}|gh[pousr]_[A-Za-z0-9]{16,}|github_pat_|xox[abpr]-|AKIA[0-9A-Z]{12,}|eyJ[A-Za-z0-9_-]{8,}|[A-Za-z0-9+/=_-]{32,}|passw|secret|token|api[-_]?key|bearer|:\/\/[^/\s]*@/i
const safeLabel = value => typeof value === 'string' && /^[A-Za-z0-9._/~:@…-]{1,64}$/.test(value) && !SECRETISH.test(value)
const label = value => value ? safeLabel(value) ? value : `#${digest(value).slice(0, 8)}` : undefined
const basename = value => value.split('/').at(-1)
const READS = new Set(['cat', 'sed', 'head', 'tail', 'nl', 'less', 'rg', 'grep', 'find', 'ls', 'wc', 'jq', 'Read', 'Grep', 'Glob'])
const SUBCOMMANDS = { git: ['status', 'diff', 'log', 'show', 'fetch', 'merge', 'push', 'add', 'commit', 'worktree', 'branch', 'rev-parse'],
  gh: ['run', 'pr', 'api', 'issue', 'repo', 'auth', 'release'], aws: ['logs', 'cloudwatch', 'ecs', 'rds-data'],
  render: ['logs', 'deploys', 'psql'], vercel: ['logs', 'ls', 'inspect'], railway: ['logs', 'status'],
  supabase: ['db', 'inspect'], npm: ['test', 'run', 'ci', 'install', 'exec'], npx: ['vitest', 'tsc', 'eslint', 'tsx'] }
const VALUE_FLAGS = { git: ['-C', '-c', '--git-dir', '--work-tree'], gh: ['-R', '--repo', '--hostname'],
  aws: ['--profile', '--region', '--endpoint-url', '--output', '--query'], npm: ['--prefix', '--workspace', '-w'], npx: ['--package', '-p'] }
const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', '修改檔案', 'apply_patch'])

// A lexer only: transcript shell text is never evaluated.
function shellSegments(text, { heredocs = false } = {}) {
  if (!heredocs && text.includes('<<')) return []
  const segments = [[]]
  let word = '', quote = '', started = false
  const flush = () => { if (started) segments.at(-1).push(word); word = ''; started = false }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\' && quote !== "'") { word += text[++i] ?? ''; started = true; continue }
    if (quote) { if (ch === quote) quote = ''; else word += ch; started = true; continue }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue }
    if (ch === '>') {
      flush(); (segments.at(-1).redirects ??= []).push(segments.at(-1).length)
      segments.at(-1).push(text[i + 1] === '>' ? (i++, '>>') : '>'); continue
    }
    if (heredocs && ch === '<' && text[i + 1] === '<') {
      flush(); (segments.at(-1).heredocs ??= []).push(segments.at(-1).length)
      i++; segments.at(-1).push(text[i + 1] === '-' ? (i++, '<<-') : '<<'); continue
    }
    if (ch === '&' && /\d/.test(text[i + 1] ?? '') && ['>', '>>'].includes(segments.at(-1).at(-1))) { word += ch; started = true; continue }
    if (';|&\n'.includes(ch)) { flush(); if (segments.at(-1).length) segments.push([]); continue }
    if (/\s/.test(ch)) { flush(); continue }
    word += ch; started = true
  }
  if (quote) return []
  flush()
  return segments
}

// Edit-only extraction: keep the existing read/provider lexer unchanged. Bodies
// belong to their command, never to shell commands quoted inside the script.
function editCommands(text, depth = 0) {
  const parsed = shellSegments(text, { heredocs: true })
  const wrapper = parsed[0]
  if (depth < 3 && parsed.length === 1 && /^(bash|zsh|sh)$/.test(basename(wrapper?.[0] ?? '')) && /^-l?c$/.test(wrapper?.[1] ?? '') && wrapper.length === 3) {
    return editCommands(wrapper[2], depth + 1)
  }
  if (!text.includes('<<')) return parsed.map(words => ({ words }))
  const lines = text.split('\n'), commands = []
  for (let line = 0; line < lines.length; line++) {
    let header = lines[line], segments = shellSegments(header, { heredocs: true })
    // Inline scripts may themselves be quoted across several lines.
    while (!segments.length && line + 1 < lines.length) {
      header += `\n${lines[++line]}`; segments = shellSegments(header, { heredocs: true })
    }
    for (const words of segments) {
      let script
      for (const index of words.heredocs ?? []) {
        const delimiter = words[index + 1], body = []
        if (!delimiter) continue
        let closed = false
        while (++line < lines.length) {
          const value = words[index] === '<<-' ? lines[line].replace(/^\t+/, '') : lines[line]
          if (value === delimiter) { closed = true; break }
          body.push(value)
        }
        if (closed) script = body.join('\n')
      }
      commands.push({ words, script })
    }
  }
  return commands
}
const INTERPRETER_WRITES = [
  { program: /^python(?:\d+(?:\.\d+)*)?$/, flags: ['-c'], writes: /\.(?:write_text|write_bytes)\s*\(|\bopen\s*\([^\n]*?,\s*(?:mode\s*=\s*)?['"][wax][bt+]*['"]|\bopen\s*\([^\n]*?\)\s*\.write\s*\(/ },
  { program: /^node$/, flags: ['-e', '--eval'], writes: /\bfs\.(?:promises\.)?writeFile(?:Sync)?\s*\(/ },
  { program: /^ruby$/, flags: ['-e'], writes: /\bFile\.(?:write|binwrite)\s*\(|\bFile\.open\s*\([^\n]*?,\s*['"][wa][b+]*['"]/ },
  { program: /^perl$/, flags: ['-e'], writes: /\bopen\s*\(?[^\n]*?,\s*['"]>>?['"]/ }
]
const fileRedirect = target => target && target !== '/dev/null' && !/^&\d+$/.test(target)
  && !/^(?:\/?tmp|\/private\/tmp|\/var\/tmp|\/private\/var\/tmp|\/var\/folders|\/private\/var\/folders)(?:\/|$)/.test(target)
  && !/^\$\{?TMP(?:DIR)?\}?(?:\/|$)/.test(target)
const SHELL_EDITS = [
  c => EDITS.has(c.program),
  c => c.program === 'tee' && c.words.slice(1).some(word => !word.startsWith('-')),
  c => ['sed', 'perl'].includes(c.program) && c.words.some(word => /^-[a-z]*i/.test(word)),
  c => (c.redirects ?? []).some(target => fileRedirect(target)),
  c => INTERPRETER_WRITES.some(row => {
    const flag = c.words.findIndex(word => row.flags.includes(word))
    return row.program.test(c.program) && row.writes.test(c.script ?? (flag > 0 ? c.words[flag + 1] ?? '' : ''))
  })
]
const GIT_EDITS = ['commit', 'apply', 'merge']
const GIT_READ_FLAGS = ['--dry-run', '--check', '--stat', '--numstat', '--summary', '--list', '--abort', '--quit', '-h', '--help']
const gitUnchanged = row => /already up[ -]to[ -]date|nothing to commit|no changes added/i.test(row.output ?? '')
const gitCompleted = step => !['pending', 'error'].includes(step.outcome) && !step.gitUnchanged
function shellEdits(text) {
  const commands = editCommands(text).map(({ words, script }) => {
    const redirects = (words.redirects ?? []).map(index => words[index + 1])
    const c = segmentContext('', [words])
    return { ...c, program: basename(c.words[0] ?? ''), script, redirects }
  })
  const edit = commands.some(c => SHELL_EDITS.some(test => test(c)))
  // Retain only a boolean so split invocation/result pages can finish the check.
  const gitEdit = !edit && commands.some(c => c.program === 'git' && GIT_EDITS.includes(c.subWords[0]) && !c.subWords.some(word => GIT_READ_FLAGS.includes(word)))
  return { edit, ...(gitEdit ? { gitEdit } : {}) }
}
function commandContext(text) {
  let segments = shellSegments(text)
  const wrapper = segments[0]
  if (segments.length === 1 && /^(bash|zsh|sh)$/.test(basename(wrapper?.[0] ?? '')) && /^-l?c$/.test(wrapper?.[1] ?? '') && wrapper.length === 3) {
    text = wrapper[2]; segments = shellSegments(text)
  }
  return segmentContext(text, segments)
}
function segmentContext(text, segments) {
  segments = segments.map(segment => {
    let words = [...segment]
    while (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0] ?? '')) words.shift()
    if (basename(words[0] ?? '') === 'agent-resource-guard' && words[1] === 'run' && words.includes('--')) words = words.slice(words.indexOf('--') + 1)
    return words
  }).filter(words => words.length && !['cd', 'export', 'set', 'source', '.'].includes(words[0]))
  const words = segments[0] ?? []
  const program = basename(words[0] ?? '').replace(/^python(?:\d+(?:\.\d+)*)?$/, 'python')
  let head = safeLabel(program) ? program : 'other'
  let index = 1
  while (words[index]?.startsWith('-')) index += VALUE_FLAGS[program]?.includes(words[index]) ? 2 : 1
  const subWords = words.slice(index)
  if (SUBCOMMANDS[head]?.includes(subWords[0])) head += ` ${subWords[0]}`
  return { text, words, head, segments, subWords }
}
const option = (words, name) => words.find(word => word.startsWith(`${name}=`))?.slice(name.length + 1) ?? (words.includes(name) ? words[words.indexOf(name) + 1] : undefined)
const hostClass = host => /(?:\.supabase\.co|\.pooler\.supabase\.com)$/.test(host) ? 'supabase' : /(?:^|\.)render\.com$/.test(host) ? 'render'
  : /\.rds\.amazonaws\.com$/.test(host) ? 'aws' : ['localhost', '127.0.0.1'].includes(host) ? 'local' : undefined
const urlMatch = (c, host, path = /./) => c.urls.some(url => host.test(url.hostname) && path.test(url.pathname))
const cli = (c, ...heads) => heads.includes(c.head)
const toolMatch = (c, names) => names.some(name => c.toolName === `railway.${name}` || c.toolName === `mcp__railway__${name}`)
const PROVIDERS = [
  { provider: 'render', intent: 'logs', test: c => cli(c, 'render logs') || urlMatch(c, /^api\.render\.com$/, /^\/v1\/logs(?:\/|$)/) },
  { provider: 'render', intent: 'deploy-status', test: c => cli(c, 'render deploys') || urlMatch(c, /^api\.render\.com$/, /^\/v1\/services\/[^/]+(?:\/deploys)?\/?$/) },
  { provider: 'render', intent: 'db-query', test: c => cli(c, 'render psql') },
  { provider: 'aws', intent: 'logs', test: c => cli(c, 'aws logs', 'aws cloudwatch') || /boto3\.client\(\s*['"](?:logs|cloudwatch)['"]/.test(c.text) || urlMatch(c, /^logs\..*\.amazonaws\.com$/) },
  { provider: 'aws', intent: 'db-query', test: c => cli(c, 'aws rds-data') },
  { provider: 'aws', intent: 'deploy-status', test: c => cli(c, 'aws ecs') && ['describe-services', 'list-tasks'].includes(c.subWords[1]) },
  { provider: 'supabase', intent: 'db-query', test: c => cli(c, 'supabase db', 'supabase inspect') || urlMatch(c, /\.supabase\.co$/, /^\/rest\/v1\//) },
  { provider: 'supabase', intent: 'logs', test: c => urlMatch(c, /^api\.supabase\.com$/, /\/(logs|analytics)(?:\/|$)/) },
  { provider: 'railway', intent: 'logs', test: c => cli(c, 'railway logs') || toolMatch(c, ['get_logs']) },
  { provider: 'railway', intent: 'deploy-status', test: c => cli(c, 'railway status') || toolMatch(c, ['list_deployments', 'environment_status']) },
  { provider: 'railway', intent: 'docs', test: c => toolMatch(c, ['docs_search', 'docs_fetch']) },
  { provider: 'vercel', intent: 'logs', test: c => cli(c, 'vercel logs') || urlMatch(c, /^api\.vercel\.com$/, /\/(logs|events)(?:\/|$)/) },
  { provider: 'vercel', intent: 'deploy-status', test: c => cli(c, 'vercel ls', 'vercel inspect') || urlMatch(c, /^api\.vercel\.com$/, /\/deployments(?:\/|$)/) },
  { provider: 'gh', intent: 'deploy-status', test: c => cli(c, 'gh run') || (cli(c, 'gh pr') && c.subWords[1] === 'checks') || (cli(c, 'gh api') && c.words.some(word => word.includes('/actions/'))) || urlMatch(c, /^api\.github\.com$/, /\/actions\//) },
  { provider: 'postgres-mcp', intent: 'db-query', test: c => ['mcp__postgres__query', 'postgres.query'].includes(c.toolName) },
  { provider: 'sqlite', intent: 'db-query', test: c => cli(c, 'sqlite3') },
  ...['supabase', 'render', 'aws', 'local'].map(provider => ({ provider, intent: 'db-query', test: c => cli(c, 'psql') && c.dbProvider === provider })),
  { provider: 'web', intent: 'docs', test: c => ['WebFetch', 'WebSearch'].includes(c.toolName) || (!toolMatch(c, ['docs_search', 'docs_fetch']) && /docs_search|query-docs/.test(c.toolName)) },
  { provider: 'repo', intent: 'docs', test: c => c.read && /(?:^|\/)(?:(?:docs|references)\/.+\.md|AGENTS\.md|CLAUDE\.md|SKILL\.md)$/.test(c.file ?? '') }
]
function classify(context) {
  const contexts = context.segments.length > 1 ? [context, ...context.segments.slice(1).map(words => ({ ...context, ...commandContext(words.map(word => JSON.stringify(word)).join(' ')) }))] : [context]
  const matches = PROVIDERS.filter(row => contexts.some(c => row.test(c)))
  if (new Set(matches.map(row => row.provider)).size !== 1) return { provider: undefined, intent: undefined }
  const { provider, intent } = matches[0]
  const { words, urls, text, file } = context
  let target
  if (provider === 'render') target = [...urls.map(url => `${url.pathname}${url.search}`), ...words].join(' ').match(/\b(?:srv|dpg)-[a-z0-9]+\b/)?.[0]
  if (provider === 'aws') target = option(words, '--log-group-name') ?? option(words, '--log-group-names') ?? text.match(/logGroupName['"]?\s*[:=]\s*['"]([^'"]+)/)?.[1]
  if (provider === 'aws' && target) target = target.split('/').filter(Boolean).slice(-2).join('/')
  if (provider === 'gh') target = option(words, '-R') ?? option(words, '--repo') ?? urls.find(url => url.hostname === 'api.github.com')?.pathname.match(/^\/repos\/([^/]+\/[^/]+)/)?.[1]
  if (file) target = shortPath(file)
  const normalized = urls.map(url => url.hostname + url.pathname).join('|')
  return { provider, intent, target: target ? label(target) : normalized ? `#${digest(normalized).slice(0, 8)}` : undefined }
}
// Query expressions are not paths. Unsupported option shapes lose their label.
function readPath(head, words, input) {
  if (input) return typeof (input.file_path ?? input.path) === 'string' ? input.file_path ?? input.path : undefined
  const values = { cat: [], head: ['-n', '-c'], tail: ['-n', '-c'], nl: ['-b', '-w', '-s'], less: [],
    rg: ['-e', '--regexp', '-f', '--file', '-g', '--glob', '--iglob', '-t', '--type', '-T', '--type-not', '-m', '--max-count', '-A', '-B', '-C'],
    grep: ['-e', '-f', '-m', '-A', '-B', '-C', '--include', '--exclude'], sed: ['-e', '-f'], jq: ['--arg', '--argjson', '--slurpfile', '--rawfile'],
    find: [], ls: [], wc: [] }
  if (!values[head]) return undefined
  const args = [], expressions = new Set(['-e', '--regexp', '-f', '--file'])
  let hasExpression = false, literal = false
  for (let i = 1; i < words.length; i++) {
    const word = words[i]
    if (word === '--') { literal = true; continue }
    if (!literal && word.startsWith('-')) {
      const flag = word.split('=')[0]
      if (expressions.has(flag)) hasExpression = true
      if (values[head].includes(flag)) { if (!word.includes('=')) i += head === 'jq' ? 2 : 1; continue }
      if (/^-(?:[nrlisvchawbqEFHoRLSNU]+|[0-9]+|[nc][0-9]+|b[atn])$/.test(word) || ['--files', '--hidden', '--line-number', '--no-heading', '--count'].includes(word)) continue
      // find's first positional operand precedes its expression flags.
      if (head === 'find') break
      return undefined
    }
    args.push(word)
  }
  if (['rg', 'grep', 'sed', 'jq'].includes(head) && !hasExpression && !(head === 'rg' && words.includes('--files'))) args.shift()
  return args[0]
}
function shortPath(path) {
  const parts = path.split('/').filter(Boolean)
  return (parts.length > 3 ? '…/' : '') + parts.slice(-3).join('/')
}
function outcome(row, head) {
  if (row.pending) return 'pending'
  const output = String(row.output ?? '').trim()
  const tail = output.slice(-300)
  if (/HTTP Error 404|\b404 Not Found|"status(?:Code)?":\s*404|ResourceNotFoundException|NoSuchKey|does not exist/i.test(tail)
      && !/command not found|Cannot find module|No such file or directory/i.test(tail)) return 'empty'
  if ((row.exitCode ?? 0) > 0 || row.kind === 'error' || row.text === '工具回傳錯誤') return ['rg', 'grep'].includes(head) && row.exitCode === 1 && !output ? 'empty' : 'error'
  if (['', '[]', '{}', 'null'].includes(output)) return 'empty'
  try {
    const object = JSON.parse(output)
    if (object && !Array.isArray(object)) {
      const arrays = Object.entries(object).filter(([, value]) => Array.isArray(value))
      if (arrays.some(([key]) => /^(logs|events|items|data|rows|results|deploys|records)$/.test(key)) && arrays.every(([, value]) => !value.length)) return 'empty'
    }
  } catch { /* Clipped/non-JSON results are not evidence of emptiness. */ }
  return output.length <= 300 && /^(?:\(0 rows?\)|0 rows?|no (?:logs?|events?|results?|rows?|matches|deploys?|data)(?: found)?\.?)$/i.test(output.split('\n').at(-1)) ? 'empty' : 'ok'
}

/** Only fingerprints and allow-listed labels leave this extraction boundary. */
export function detourSteps(messages) {
  const groups = new Map()
  for (const row of flatten(messages)) {
    if (row.parentExecutionId || !['command', 'tool', 'subagent', 'error'].includes(row.kind)) continue
    const x = digest(row.executionId ?? row.id).slice(0, 12)
    const group = groups.get(x)
    if (group) group.last = row
    else if (row.kind !== 'error') groups.set(x, { first: row, last: row })
  }
  return [...groups].map(([x, { first, last }]) => {
    const resultOnly = ['工具結果', '工具回傳錯誤'].includes(first.text)
    const completion = { outcome: outcome(last, ''), ...(gitUnchanged(last) ? { gitUnchanged: true } : {}) }
    if (resultOnly) return { x, ...completion, searchEmpty: last.exitCode === 1 && !String(last.output ?? '').trim() }
    const command = first.kind === 'command'
    const c = command ? commandContext(first.text ?? '') : { text: '', words: [], segments: [], head: undefined }
    c.toolName = command ? '' : first.text ?? ''
    let input = null
    // Only Claude invocation rows carry input here; Codex rows carry results and an exitCode.
    if (!command && first.pending && first.exitCode === undefined) { try { input = JSON.parse(first.output) } catch { /* clipped input */ } }
    const knownInput = input && typeof input === 'object' && !Array.isArray(input) && Object.keys(input).length > 0
    const edits = command ? shellEdits(c.text) : {}
    const edit = EDITS.has(c.toolName) || Boolean(edits.edit || (edits.gitEdit && gitCompleted(completion)))
    c.read = !edit && (READS.has(c.head) || READS.has(c.toolName))
    c.file = c.read ? readPath(c.head, c.words, input) : undefined
    if (typeof c.file !== 'string') c.file = undefined
    c.urls = [...c.text.matchAll(/https?:\/\/[^\s'"\\)]+/g)].flatMap(([value]) => { try { return [new URL(value)] } catch { return [] } })
    const dsn = c.words.find(word => /^postgres(?:ql)?:\/\//.test(word))
    let host = option(c.words, '-h') ?? ''
    if (dsn) { try { host = new URL(dsn).hostname } catch { host = '' } }
    c.dbProvider = hostClass(host)
    const classified = classify(c)
    return { x, tool: first.kind === 'subagent' ? 'subagent' : command ? 'command' : /^[A-Za-z0-9_.:-]{1,64}$/.test(c.toolName) && !SECRETISH.test(c.toolName) ? c.toolName : 'other',
      head: c.head, ...classified, target: classified.target ?? (c.file ? label(shortPath(c.file)) : undefined),
      // A tool name alone cannot establish that two reads used the same query.
      f: (command ? c.text.trim() : knownInput) ? digest([first.kind, command ? c.text.trim() : first.text, input]).slice(0, 12) : undefined,
      ...completion, ...(edits.gitEdit ? { gitEdit: true } : {}),
      outcome: outcome(last, c.head), edit, submit: c.text.includes('ATELIER_STAGE_RESULT_HELPER'), read: c.read || Boolean(classified.intent) }
  })
}
function mergeSteps(earlier, later) {
  const steps = new Map(earlier.map(step => [step.x, step]))
  for (const step of later) {
    const previous = steps.get(step.x)
    const merged = previous ? { ...step, ...previous, outcome: step.searchEmpty && ['rg', 'grep'].includes(previous.head) ? 'empty' : step.outcome === 'pending' ? previous.outcome : step.outcome } : step
    if (merged.gitEdit) merged.edit = gitCompleted(merged)
    steps.set(step.x, merged)
  }
  return [...steps.values()]
}
function summarize(steps, record, task, dropped = 0) {
  const runs = new Map(), reads = new Map(), repeated = new Map(), switches = []
  for (const [index, step] of steps.entries()) {
    if (step.edit || step.submit) runs.clear()
    if (step.edit) reads.clear()
    if (step.outcome === 'pending') continue
    if (step.read && step.f) {
      const repeat = reads.get(step.f) ?? { f: step.f, target: step.target, count: 0, first: index }
      repeat.count++; reads.set(step.f, repeat)
      if (repeat.count >= 3 && repeat.count >= (repeated.get(step.f)?.count ?? 0)) repeated.set(step.f, repeat)
    }
    if (!step.intent) continue
    const run = runs.get(step.intent) ?? []
    if (step.outcome === 'error') { runs.delete(step.intent); continue }
    const others = run.filter(item => item.provider !== step.provider)
    if (step.outcome === 'ok' && others.length && others.every(item => item.outcome === 'empty')) {
      switches.push({ intent: step.intent, providers: [...new Set(others.map(item => item.provider)), step.provider], from: others[0].index, to: index, wasted: index - others[0].index })
      runs.delete(step.intent)
    } else { run.push({ provider: step.provider, outcome: step.outcome, index }); runs.set(step.intent, run) }
  }
  const repeats = [...repeated.values()]
  const starts = [...switches.map(item => item.from), ...repeats.map(item => item.first)]
  const traceFrom = Math.max(0, (starts.length ? Math.min(...starts) : 0) - 5)
  const editAt = steps.findIndex(step => step.edit || step.submit)
  return { taskId: task.id, recordId: record.id, projectId: task.projectId ?? null, workflowId: task.workflowId, nodeId: record.nodeId, nodeName: record.nodeName,
    at: record.completedAt ?? record.createdAt, tokens: (record.inputTokens ?? 0) + (record.outputTokens ?? 0), toolCalls: steps.length + dropped,
    firstEditAt: editAt < 0 || dropped ? null : editAt, switches, repeats, unclassifiedReads: steps.filter(step => step.read && !step.provider).length,
    trace: steps.slice(traceFrom, traceFrom + 60).map((step, i) => `${traceFrom + i + 1 + dropped} ${step.head ?? step.tool ?? '-'} ${step.provider ? `${step.provider}/${step.intent}` : '-'} ${step.target ?? '-'} ${step.outcome}`),
    traceFrom: traceFrom + dropped, traceTruncated: dropped > 0 || traceFrom > 0 || steps.length > traceFrom + 60 }
}
const median = values => { const sorted = [...values].sort((a, b) => a - b); return (sorted[Math.floor(sorted.length / 2)] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 }
function detourReport(state, since) {
  const summaries = Object.values(state.records).flatMap(record => record.detour?.at >= since ? [record.detour] : [])
  const cells = new Map()
  const cellKey = item => JSON.stringify([item.projectId, item.workflowId, item.nodeId])
  for (const summary of summaries) { const key = cellKey(summary); cells.set(key, [...(cells.get(key) ?? []), summary]) }
  const candidates = summaries.flatMap(summary => {
    const signals = [...summary.switches.map(item => ({ type: 'provider-switch', ...item })), ...summary.repeats.map(item => ({ type: 'repeated-read', target: item.target, count: item.count, wasted: item.count - 1 }))]
    for (const [type, field] of [['step-count', 'toolCalls'], ['slow-start', 'firstEditAt']]) {
      const peers = cells.get(cellKey(summary)).map(item => item[field]).filter(value => value !== null && (field !== 'toolCalls' || value > 0))
      const baseline = median(peers)
      if (peers.length >= 5 && summary[field] >= 10 && summary[field] >= baseline * 2) signals.push({ type, [field]: summary[field], median: baseline, cellRecords: peers.length, wasted: summary[field] - baseline })
    }
    if (!signals.length) return []
    signals.sort((a, b) => b.wasted - a.wasted)
    const { switches, repeats, at, firstEditAt, unclassifiedReads, ...candidate } = summary
    return [{ ...candidate, signal: signals[0].type, signals, score: signals[0].wasted }]
  }).sort((a, b) => b.score - a.score || b.tokens - a.tokens || a.recordId.localeCompare(b.recordId)).slice(0, 10)
  const fingerprint = digest(candidates), changed = fingerprint !== state.detourFingerprint
  state.detourFingerprint = fingerprint
  return { changed, candidates: changed ? candidates : [], coverage: { analyzedRecords: summaries.length,
    accumulatingRecords: Object.values(state.records).filter(record => record.steps).length, cells: cells.size,
    cellsWithBaseline: [...cells.values()].filter(cell => cell.filter(item => item.toolCalls > 0).length >= 5).length,
    unclassifiedReads: summaries.reduce((sum, item) => sum + item.unclassifiedReads, 0) },
    limitations: ['Bounded samples: 20 tasks and 12 transcript pages per run.', 'Main thread only; subagent internals count as one step.',
      'Codex MCP calls have no arguments, so targets may be unknown.', 'Explicit classification table; unknown commands stay unclassified.',
      'A detour is a lead to judge against the transcript; overflowed records retain only their last 2000 steps.'] }
}

export async function daemonRead(path, input, { env = process.env, request = fetch } = {}) {
  if (!['task.list', 'task.stageRecords', 'task.runTranscript', 'efficiency.tokens'].includes(path)) throw Error('Read procedure not allowed')
  const req = buildRequest(path, input, env)
  const url = new URL(req.url)
  // A local audit must never forward its daemon credential to a supplied remote URL.
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw Error('Use a loopback daemon URL')
  const response = await request(req.url, { ...req.init, redirect: 'error', signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw Error(`Read failed: ${path} (HTTP ${response.status})`)
  const body = await response.json()
  if (body.ok !== true) throw Error(`Read failed: ${path}`)
  return body.result
}

// Version 2 checkpoints came from the retired detour/sequence audit. Their task
// rotation, signals and records share version 1 shapes; the widened state is dropped.
function migrate(previous) {
  if (previous.schemaVersion === SCHEMA_VERSION) return structuredClone(previous)
  if (previous.schemaVersion === 2) return { schemaVersion: SCHEMA_VERSION, tasks: structuredClone(previous.tasks ?? {}),
    signals: structuredClone(previous.signals ?? {}), records: structuredClone(previous.records ?? {}) }
  return { schemaVersion: SCHEMA_VERSION }
}

export async function audit({ call = daemonRead, previous = {}, now = Date.now(), maxTasks = 20, maxPages = 12, days = 7 } = {}) {
  const since = now - days * DAY
  const state = migrate(previous)
  state.records ??= {}
  state.signals ??= {}
  // Another classifier's detours leave the report now; their transcripts are re-read in turn.
  for (const cached of Object.values(state.records)) if (cached.detourVersion !== DETOUR_VERSION) for (const field of DERIVED) delete cached[field]
  const efficiency = await call('efficiency.tokens', { days })
  const all = await call('task.list', {})
  const tasks = all.filter(task => task.workflowId && Math.max(task.updatedAt ?? 0, task.completedAt ?? 0, task.createdAt ?? 0) >= since)
    .sort((a, b) => (state.tasks?.[a.id] ?? 0) - (state.tasks?.[b.id] ?? 0) || (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  state.tasks ??= {}
  const selected = tasks.slice(0, maxTasks)
  const pending = []
  const errors = []
  let stages = 0
  for (const task of selected) {
    state.tasks[task.id] = now
    let records
    try { records = await call('task.stageRecords', { taskId: task.id }) }
    catch { errors.push({ taskId: task.id, phase: 'records' }); continue }
    for (const record of records) {
      if (Math.max(record.completedAt ?? 0, record.createdAt ?? 0) < since) continue
      // Human decisions have no run transcript. Zero-token done records may be scripts;
      // still sample them, rather than guessing runtime from a node's current assignee.
      stages++
      const key = digest([record.status, record.completedAt, record.inputTokens, record.outputTokens, record.errorCode])
      const cached = state.records[record.id]
      const current = cached?.key === key && cached.detourVersion === DETOUR_VERSION
      if (cached && (!current || record.status === 'running')) {
        for (const field of DERIVED) delete cached[field]
      }
      const today = Math.floor(now / DAY)
      if (current && cached.complete && (record.status !== 'running' || cached.day === today)) continue
      pending.push({ task, record, key, cached: current ? cached : undefined })
    }
  }
  pending.sort((a, b) => (a.cached?.readAt ?? 0) - (b.cached?.readAt ?? 0) || a.record.createdAt - b.record.createdAt)
  let pages = 0
  for (const { task, record, key, cached } of pending.slice(0, maxPages)) {
    try {
      // Explicit `before` returns a full bounded page. `tail:true` returns only
      // the latest message and silently misses failures earlier in that page.
      const beforeCursor = cached?.complete && record.status === 'running' ? Number.MAX_SAFE_INTEGER : cached?.before ?? Number.MAX_SAFE_INTEGER
      const page = await call('task.runTranscript', { recordId: record.id, before: beforeCursor })
      pages++
      for (const signal of failureSignals(page.messages ?? [])) {
        const id = digest([record.id, signal.executionId, signal.category])
        state.signals[id] = { ...signal, taskId: task.id, workflowId: task.workflowId,
          nodeId: record.nodeId, recordId: record.id, at: state.signals[id]?.at ?? record.completedAt ?? now }
      }
      const before = page.startOffset ?? 0
      state.records[record.id] = { key, detourVersion: DETOUR_VERSION, before, complete: before === 0, day: Math.floor(now / DAY), readAt: now }
      if (record.status !== 'running') {
        const fresh = beforeCursor === Number.MAX_SAFE_INTEGER
        const merged = mergeSteps(detourSteps(page.messages ?? []), fresh ? [] : cached?.steps ?? [])
        const dropped = (fresh ? 0 : cached?.stepsDropped ?? 0) + Math.max(0, merged.length - MAX_STEPS)
        const steps = merged.slice(-MAX_STEPS)
        if (before === 0) state.records[record.id].detour = summarize(steps, record, task, dropped)
        else Object.assign(state.records[record.id], { steps, stepsDropped: dropped, stepsOverflow: dropped > 0 })
      }
    } catch {
      // Failed reads rotate too; preserve the unread page rather than letting
      // one broken transcript consume every later invocation's page budget.
      state.records[record.id] = { ...cached, key, detourVersion: DETOUR_VERSION, before: cached?.complete ? Number.MAX_SAFE_INTEGER : cached?.before,
        complete: false, day: Math.floor(now / DAY), readAt: now }
      errors.push({ taskId: task.id, recordId: record.id, phase: 'transcript' })
    }
  }
  for (const [id, signal] of Object.entries(state.signals)) if (signal.at < since) delete state.signals[id]
  for (const [id, record] of Object.entries(state.records)) if (record.readAt < since) delete state.records[id]
  for (const [id, at] of Object.entries(state.tasks)) if (at < since) delete state.tasks[id]
  const groups = new Map()
  for (const signal of Object.values(state.signals)) {
    const id = `${signal.workflowId}:${signal.nodeId}:${signal.category}`
    const group = groups.get(id) ?? { workflowId: signal.workflowId, nodeId: signal.nodeId, category: signal.category, remedy: signal.remedy, occurrences: [] }
    group.occurrences.push(signal)
    groups.set(id, group)
  }
  const candidates = [...groups.values()].filter(group => group.occurrences.length >= 2)
    .sort((a, b) => b.occurrences.length - a.occurrences.length)
  const fingerprint = digest(candidates)
  const changed = fingerprint !== state.fingerprint
  state.fingerprint = fingerprint
  state.at = now
  return { state, report: { at: now, days, changed, candidates: changed ? candidates : [],
    detours: detourReport(state, since),
    coverage: { recentTasks: tasks.length, inspectedTasks: selected.length, stageRecords: stages, transcriptPages: pages,
      pendingTranscripts: Math.max(0, pending.length - pages), errors },
    // A drill-down priority, never a new score or a claim of money saved.
    highCostSteps: (efficiency.steps ?? []).filter(step => step.reworkShare > 0 || step.reworkTokenShare > 0)
      .sort((a, b) => (b.tokensPerVisit?.headline ?? 0) - (a.tokensPerVisit?.headline ?? 0)).slice(0, 5),
    limitations: ['Bounded transcript samples; tool outputs may be truncated by the daemon.',
      'Counts are failure evidence, not proven redundant retries or cost savings.',
      'Running records are sampled daily or when recorded usage changes; shell failures inside successful tools can be missed.',
      'Confirm each candidate against its task and exact transcript before changing a workflow.'] } }
}

async function writePrivate(path, value) {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  const file = await open(temporary, 'wx', 0o600)
  try { await file.writeFile(JSON.stringify(value, null, 2) + '\n'); await file.sync() }
  finally { await file.close() }
  try { await rename(temporary, path) } catch (error) { await unlink(temporary).catch(() => {}); throw error }
}

export async function run(argv, options = {}) {
  if (argv.length !== 2 || argv[0] !== '--state') throw Error('usage: workflow-friction-audit.mjs --state <private-checkpoint.json>')
  const path = resolve(argv[1])
  await mkdir(dirname(path), { recursive: true })
  // Concurrent/manual reviews share one checkpoint and must not repeat its reads.
  const lockPath = `${path}.lock`
  const lock = await open(lockPath, 'wx', 0o600)
  try {
    await lock.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }))
    let previous = {}
    try { previous = JSON.parse(await readFile(path, 'utf8')) } catch (error) { if (error.code !== 'ENOENT') throw error }
    const result = await audit({ ...options, previous })
    await writePrivate(path, result.state)
    console.log(JSON.stringify(result.report, null, 2))
    return result.report.coverage.errors.length ? 1 : 0
  } finally { await lock.close(); await unlink(lockPath) }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = await run(process.argv.slice(2)) }
  catch (error) { console.error(error.message); process.exitCode = 1 }
}
