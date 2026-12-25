// @vitest-environment node
// Moved from core src/main/agent-call-marker.test.ts: the owner charter and wake prompts teach raw calls, so each says an agent run is calling.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const SENDS = /curl\b[^\n]*\/call\b|POST[^\n]{0,60}\/call\b/

it('marks every call the charter or a wake teaches as an agent run', () => {
  const source = join(__dirname, '../src'), seen: string[] = [], missing: string[] = []
  for (const name of readdirSync(source).filter(file => file.endsWith('.ts'))) {
    const lines = readFileSync(join(source, name), 'utf8').split('\n')
    lines.forEach((line, index) => {
      if (!SENDS.test(line)) return
      seen.push(name)
      if (!lines.slice(index, index + 6).join('\n').toLowerCase().includes('x-atelier-agent-run')) missing.push(`${name}: ${line.trim().slice(0, 120)}`)
    })
  }
  expect(missing).toEqual([])
  const context = readFileSync(join(source, 'atelier-owner-context.ts'), 'utf8')
  expect(context).toContain('Start with owner.status (POST')
  expect(context).toContain('API: POST')
  expect(seen.filter(name => name === 'atelier-owner-context.ts').length).toBeGreaterThanOrEqual(2)
})
