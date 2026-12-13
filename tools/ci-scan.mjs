// Reuse the host vault reader and scanner. Terms never enter argv, env or output.
import { existsSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { dataDir, publisherConfig } from './ci-policy.mjs'

// Only the core worker's formatted results are safe to display locally.
class ScanHits extends Error {
  constructor(hits) {
    super('Forbidden-term scan failed')
    this.hits = [...hits]
  }
}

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
        if (result?.error || !Array.isArray(result?.value) || result.value.some(hit => typeof hit !== 'string')) {
          reject(new Error('Forbidden-term scan failed'))
        } else if (result.value.length) reject(new ScanHits(result.value))
        else accept()
      })
      worker.postMessage({ id: 1, action: 'scan', input: { root, allow: config.allow ?? [], tracked: true, dirs: ['out'] } })
    })
  } finally { clearTimeout(timer); await worker.terminate() }
}

export async function runScan({ argv, root, core, data = dataDir, out = console.log, err = console.error }) {
  const report = argv.includes('--report')
  if (report && !existsSync(join(root, 'out'))) {
    err('No staged output: run npm run stage first')
    return 1
  }
  try {
    await scanDist({ root, core, data })
  } catch (error) {
    if (!report) {
      err('Forbidden-term scan failed or unavailable; publication stopped')
    } else if (error instanceof ScanHits) {
      err(`Forbidden-term scan: ${error.hits.length} hit(s)`)
      for (const hit of error.hits) err(hit)
      err('Replace the matching text with fictional data; do not add allow-list exceptions for it')
    } else {
      err('Forbidden-term scan unavailable (terms, scanner or timeout); nothing was checked')
    }
    return 1
  }
  out('Forbidden-term scan passed')
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await runScan({ argv: process.argv.slice(2), root: process.cwd(), core: join(homedir(), 'atelier') })
}
