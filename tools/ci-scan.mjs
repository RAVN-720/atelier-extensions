// Reuse the host vault reader and scanner. Terms never enter argv, env or output.
import { Worker } from 'node:worker_threads'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dataDir, publisherConfig } from './ci-policy.mjs'

export async function scanDist({ root, core, data = dataDir, timeoutMs = 120_000 }) {
  const config = publisherConfig(data)
  const { readTerms, sanitizedEnv } = await import(pathToFileURL(join(core, 'scripts/extensions-dist.ts')))
  const { parseTerms } = await import(pathToFileURL(join(core, 'scripts/lib/forbidden-terms.mjs')))
  const text = await readTerms(data, 'c8004e2d-15e9-4087-ba12-1522f0b2dc14')
  const worker = new Worker(pathToFileURL(join(core, 'scripts/lib/extensions-dist-scan-worker.mjs')), {
    workerData: { terms: parseTerms(text), rawTerms: text.split(/\r?\n/).map(line => line.trim()).filter(Boolean) },
    env: sanitizedEnv(), execArgv: [],
  })
  let timer
  try {
    await new Promise((accept, reject) => {
      timer = setTimeout(() => reject(new Error('Scan timed out')), timeoutMs)
      worker.once('error', () => reject(new Error('Scanner unavailable')))
      worker.once('exit', () => reject(new Error('Scanner exited before its result')))
      worker.once('message', result => {
        if (result.error || !Array.isArray(result.value) || result.value.length) reject(new Error('Forbidden-term scan failed'))
        else accept()
      })
      worker.postMessage({ id: 1, action: 'scan', input: { root, allow: config.allow ?? [], tracked: true, dirs: ['out'] } })
    })
  } finally { clearTimeout(timer); await worker.terminate() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await scanDist({ root: process.cwd(), core: join(homedir(), 'atelier') })
    console.log('Forbidden-term scan passed')
  } catch { console.error('Forbidden-term scan failed or unavailable; publication stopped'); process.exitCode = 1 }
}
