/** Daemon call envelope and execution identity, shared by the optional commands. */
const agentRunHeader = (env = process.env) =>
  env.ATELIER_EXECUTION_KIND || env.ATELIER_TASK_ID || env.ATELIER_CONVERSATION_ID ? { 'x-atelier-agent-run': '1' } : {}

export const daemonHeaders = (env = process.env) => ({
  'content-type': 'application/json', ...agentRunHeader(env),
  ...(env.ATELIER_TOKEN ? { authorization: `Bearer ${env.ATELIER_TOKEN}` } : {})
})

const USAGE = "usage: npm run call -- <handler.path> ['<json input>'] | --health"

export function buildRequest(argv, env = process.env) {
  const base = (env.ATELIER_DAEMON_URL || env.ATELIER_URL || 'http://127.0.0.1:8787').replace(/\/+$/, '')
  const headers = daemonHeaders(env)
  const [first, raw, ...rest] = argv
  if (first === '--health' && raw === undefined) return { url: `${base}/health`, init: { method: 'GET', headers } }
  if (!first || first.startsWith('-') || rest.length) throw new Error(USAGE)
  let input
  if (raw !== undefined) {
    try { input = JSON.parse(raw) } catch { throw new Error(`input is not valid JSON: ${raw}`) }
  }
  return { url: `${base}/call`, init: { method: 'POST', headers, body: JSON.stringify(input === undefined ? { path: first } : { path: first, input }) } }
}
