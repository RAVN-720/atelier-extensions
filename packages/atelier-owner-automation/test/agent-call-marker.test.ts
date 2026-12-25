// @vitest-environment node
// Moved from core src/main/agent-call-marker.test.ts: the owner charter and wake prompts teach raw calls, so each says an agent run is calling.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const SENDS = /curl\b[^\n]*\/call\b|POST[^\n]{0,60}\/call\b/

it('marks every call the charter or a wake teaches as an agent run', () => {
  const source = join(__dirname, '../src'), seen: string[] = [], missing: string[] = []
  const charters = join(__dirname, '../charters')
  const files = [
    ...readdirSync(source).filter(file => file.endsWith('.ts')).map(file => join(source, file)),
    ...readdirSync(charters).filter(file => file.endsWith('.txt')).map(file => join(charters, file))
  ]
  for (const name of files) {
    const lines = readFileSync(name, 'utf8').split('\n')
    lines.forEach((line, index) => {
      if (!SENDS.test(line)) return
      seen.push(name)
      if (!lines.slice(index, index + 6).join('\n').toLowerCase().includes('x-atelier-agent-run')) missing.push(`${name}: ${line.trim().slice(0, 120)}`)
    })
  }
  expect(missing).toEqual([])
  const context = readFileSync(join(source, 'atelier-owner-context.ts'), 'utf8')
  expect(context).toContain('Start with owner.status (POST')
  const primary = join(charters, 'primary.txt')
  expect(readFileSync(primary, 'utf8')).toContain('API: POST')
  expect(seen).toContain(join(source, 'atelier-owner-context.ts'))
  expect(seen).toContain(primary)
})
