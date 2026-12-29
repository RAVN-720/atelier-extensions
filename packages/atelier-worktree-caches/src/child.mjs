import { spawn } from 'node:child_process'
import report from './report-wasm.json' with { type: 'json' }

export const compiled = new WebAssembly.Module(Buffer.from(report.wasm, 'base64'))

// Rust owns framing and the raw byte budget. Decode the one selected line
// with Node's UTF-8 replacement rules. A fresh view follows every guest call
// since appending to a line may grow the WebAssembly memory.
export function reportStream(maxBuffer) {
  let reader = new WebAssembly.Instance(compiled).exports
  const start = reader.start(maxBuffer), size = 65536
  const discard = () => { reader = undefined }
  return {
    discard,
    write(chunk) {
      if (!reader) return false
      for (let at = 0; at < chunk.length; at += size) {
        const n = Math.min(size, chunk.length - at)
        const pos = reader.reserve(n)
        if (!pos) {
          discard()
          return false
        }
        chunk.copy(Buffer.from(reader.memory.buffer, pos, n), 0, at, at + n)
        reader.consume(false)
      }
      return true
    },
    finish() {
      if (!reader) return null
      const n = reader.consume(true)
      const report = Buffer.from(reader.memory.buffer, start, n).toString()
      discard()
      return report
    }
  }
}

/** execFile ignores detached. Use spawn so a negative pid always addresses
 * this CLI's group, never the host agent or unrelated cleanup processes.
 * Windows has no process groups: signal the child itself there. */
export function runChild(command, args, options) {
  const windows = (options.platform ?? process.platform) === 'win32'
  const child = spawn(command, args, { env: options.env, detached: !windows, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const stream = reportStream(options.maxBuffer)
  let terminated = false
  let grace
  function signal(name) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    try { if (windows) child.kill(name); else process.kill(-child.pid, name) } catch { /* Already exited. */ }
  }
  function terminate(ms) {
    if (!terminated) signal('SIGTERM')
    terminated = true
    clearTimeout(grace)
    grace = setTimeout(() => signal('SIGKILL'), ms)
  }
  const timeout = setTimeout(() => terminate(30_000), options.timeout)
  const output = new Promise((resolve, reject) => {
    function receive(chunk) {
      if (!stream.write(chunk) && !terminated) terminate(3000)
    }
    function finish(code) {
      // Keep no dangling rejection handler on a successfully closed child.
      child.off('error', reject)
      child.stdout.off('data', receive)
      const report = code === 0 ? stream.finish() : null
      if (report !== null) resolve(report)
      else reject(new Error('Worktree cache child failed'))
    }
    child.stdout.on('data', receive)
    child.once('error', reject)
    child.once('close', finish)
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
