#!/usr/bin/env node
// Runs one npm script in every workspace package that defines it, in folder order.
// `npm run --workspaces` fails when packages/ is empty; this runner succeeds with nothing to do.
//   node tools/workspaces.mjs <script>
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { REPO_ROOT, workspaceDirs } from './stage-dist.mjs'

export function runScript(script, { root = REPO_ROOT, selected, run = (dir) => execFileSync('npm', ['run', script], { cwd: dir, stdio: 'inherit' }) } = {}) {
  const ran = []
  for (const dir of workspaceDirs(root)) {
    if (selected && !selected.has(relative(root, dir))) continue
    if (!existsSync(join(dir, 'package.json'))) continue
    const scripts = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).scripts ?? {}
    if (!scripts[script]) continue
    run(dir)
    ran.push(relative(root, dir))
  }
  return ran
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const script = process.argv[2]
  if (!script) { console.error('usage: node tools/workspaces.mjs <script>'); process.exit(2) }
  try { const ran = runScript(script); console.log(`workspaces: ${script} ran in ${ran.length} package(s)`) }
  catch (error) { console.error(`workspaces: ${script} failed${error.status ? ` (exit ${error.status})` : ''}`); process.exit(1) }
}
