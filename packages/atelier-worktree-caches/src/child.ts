import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import { wasm } from './report-wasm.json'

const compiled = new WebAssembly.Module(Buffer.from(wasm, 'base64'))

/** Child diagnostics and ownership prompts precede the final JSON line.
 * Count raw bytes, including partial UTF-8, and keep control bytes unchanged
 * for the independent ownership relay that also listens to stdout. */
export function reportStream(maxBuffer: number) {
  const kernel = new WebAssembly.Instance(compiled).exports as {
    memory: WebAssembly.Memory; fragment(): number; units(): number; boundaries(length: number): void
  }
  const ptr = kernel.fragment(), units = kernel.units()
  const scratch = Buffer.from(kernel.memory.buffer, ptr, units * 2)
  const decoder = new StringDecoder('utf8')
  let partial = '', last = '', remaining = maxBuffer
  function feed(value: string) {
    for (let at = 0; at < value.length; at += units) {
      const piece = value.slice(at, at + units)
      scratch.write(piece, 'utf16le')
      kernel.boundaries(piece.length)
      const from = scratch.readUInt32LE(), end = scratch.readUInt32LE(4), next = scratch.readUInt32LE(8)
      if (end) last = (from ? '' : partial) + piece.slice(from, end)
      partial = next ? piece.slice(next) : partial + piece
    }
  }
  function discard() {
    partial = last = ''
    remaining = -1
  }
  return {
    discard,
    write(chunk: Buffer) {
      if (remaining < chunk.length) { discard(); return false }
      remaining -= chunk.length
      feed(decoder.write(chunk))
      return true
    },
    finish() {
      if (remaining < 0) return null
      feed(decoder.end())
      const report = last
      discard()
      return report
    }
  }
}

/** execFile ignores detached. Use spawn so a negative pid always addresses
 * this CLI's group, never the host agent or unrelated cleanup processes. */
export function runChild(command: string, args: string[], options: {
  env: NodeJS.ProcessEnv; timeout: number; maxBuffer: number
}) {
  const child = spawn(command, args, { env: options.env, detached: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const stream = reportStream(options.maxBuffer)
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
      if (!stream.write(chunk) && !terminated) terminate(3000)
    })
    child.once('error', reject)
    child.once('close', code => {
      const report = code === 0 ? stream.finish() : null
      if (report !== null) resolve(report)
      else reject(new Error('Worktree cache child failed'))
    })
  }).finally(() => {
    stream.discard()
    clearTimeout(timeout)
    clearTimeout(grace)
  })
  return { child, output, stop: async () => {
    clearTimeout(timeout)
    terminate(3000)
    await output.catch(() => {})
  } }
}
