import { spawn } from 'node:child_process'

/** execFile ignores detached. Use spawn so a negative pid always addresses
 * this CLI's group, never the host agent or unrelated cleanup processes. */
export function runChild(command: string, args: string[], options: {
  env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number
}) {
  const child = spawn(command, args, { env: options.env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const chunks: Buffer[] = []
  let bytes = 0
  let terminated = false
  let grace: ReturnType<typeof setTimeout> | undefined
  function signal(name: NodeJS.Signals) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    try { process.kill(-child.pid, name) } catch { /* Already exited. */ }
  }
  function terminate(ms: number) {
    if (!terminated) signal('SIGTERM')
    terminated = true
    clearTimeout(grace)
    grace = setTimeout(() => signal('SIGKILL'), ms)
  }
  const timeout = setTimeout(() => terminate(30_000), options.timeout)
  const output = new Promise<string>((resolve, reject) => {
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes <= options.maxBuffer) chunks.push(chunk)
      else if (!terminated) terminate(3000)
    })
    child.once('error', reject)
    child.once('close', code => {
      if (code === 0 && bytes <= options.maxBuffer) resolve(Buffer.concat(chunks).toString('utf8'))
      else reject(new Error('Worktree cache child failed'))
    })
  }).finally(() => {
    clearTimeout(timeout)
    clearTimeout(grace)
  })
  return { child, output, stop: async () => {
    clearTimeout(timeout)
    terminate(3000)
    await output.catch(() => {})
  } }
}
