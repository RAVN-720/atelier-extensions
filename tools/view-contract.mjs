import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// Inspect the shipped code, including managed manifests and vanilla JS views.
// This is a wiring guard. Interaction and layout still require rendered tests.
export function viewContract(view, script, css) {
  if (['atelier-timebox.panel', 'atelier-timebox.badge'].includes(view.id)) return [] // docs/timebox-archive.md
  const issues = []
  if (!/max-(?:inline-size|width)|min-width:\s*0|@container|@media[^{}]*width/.test(css))
    issues.push('missing responsive layout')
  if (view.procedures?.length) {
    for (const name of ['readConfirmed','saveConfirmed','trackRead']) {
      if (!script.includes(name)) issues.push('missing ' + name)
    }
    if (!/data-append-key|\.appendKey\b/.test(script)) issues.push('missing stable row identity')
  }
  return issues.map(issue => view.id + ': ' + issue)
}

export function verifyViewContracts(out) {
  const errors = []
  for (const name of readdirSync(out)) {
    const folder = join(out, name)
    const manifest = ['extension.json','package.json'].map(file => join(folder,file)).find(file => existsSync(file))
    if (!manifest) continue
    const { contributes } = JSON.parse(readFileSync(manifest, 'utf8'))
    for (const view of contributes?.views ?? []) {
      const read = file => file ? readFileSync(join(folder, file),'utf8') : ''
      errors.push(...viewContract(view, read(view.script), read(view.style)))
    }
  }
  return errors
}
