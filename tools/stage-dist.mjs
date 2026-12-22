#!/usr/bin/env node
// Builds out/: one folder per package (mode 0644 files) and a sorted index.json. Run after `npm run build`. Never runs package scripts.
//   SDK package (package.json):      the files `npm pack` would publish plus its `icon`, with a normalized package.json.
//   Managed package (extension.json): extension.json, the `npm pack` files of its workspace package.json if it has one, and every
//                                     file the manifest names (server entry, readme, changelog, emblem, workflows, skill folders);
//                                     its package.json is workspace metadata and is not shipped.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EXTENSION_ID } from './lib/rules.mjs'
import { NORMALIZED_FIELDS } from './lib/manifest.mjs'
import { MANIFEST_FILE, manifestReferences } from './lib/extension-manifest.mjs'

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const isPackageDir = dir => existsSync(join(dir, 'package.json')) || existsSync(join(dir, MANIFEST_FILE))

/** Package folders from the root package.json workspaces (a package.json or an extension.json); supports literal paths and `<dir>/*`. */
export function workspaceDirs(root) {
  const patterns = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).workspaces ?? []
  const dirs = []
  for (const pattern of patterns) {
    if (pattern.endsWith('/*')) {
      const base = join(root, pattern.slice(0, -2))
      if (!existsSync(base)) continue
      for (const name of readdirSync(base).sort()) {
        const dir = join(base, name)
        if (lstatSync(dir).isDirectory() && isPackageDir(dir)) dirs.push(dir)
      }
    } else if (isPackageDir(join(root, pattern))) dirs.push(join(root, pattern))
  }
  return dirs
}

/** The file list `npm pack` would publish, without running prepack/prepare scripts. */
export function packFiles(dir) {
  const output = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const [result] = JSON.parse(output)
  return result.files.map(file => file.path).sort()
}

/** Files below dir as relative paths, skipping hidden names and node_modules (npm pack skips them too). */
export function listFiles(dir, prefix = '') {
  const found = []
  if (!existsSync(dir)) return found
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.') || name === 'node_modules') continue
    const full = join(dir, name)
    if (lstatSync(full).isDirectory()) found.push(...listFiles(full, `${prefix}${name}/`))
    else found.push(prefix + name)
  }
  return found
}

export function normalizedManifest(source) {
  const out = {}
  for (const field of NORMALIZED_FIELDS) if (source[field] !== undefined) out[field] = source[field]
  return out
}

export function stage({ root = REPO_ROOT, out = join(root, 'out'), log = console.log } = {}) {
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  const ids = [], notices = []
  for (const dir of workspaceDirs(root)) {
    const folder = relative(root, dir), managed = existsSync(join(dir, MANIFEST_FILE))
    const source = existsSync(join(dir, 'package.json')) ? JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) : undefined
    const raw = managed ? JSON.parse(readFileSync(join(dir, MANIFEST_FILE), 'utf8')) : undefined
    if (managed && source?.engines && typeof source.engines === 'object' && Object.hasOwn(source.engines, 'atelier')) {
      throw new Error(`${folder}: a package must declare only one extension manifest format (extension.json and engines.atelier in package.json)`)
    }
    const id = managed ? raw?.id : source.name
    if (typeof id !== 'string' || !EXTENSION_ID.test(id)) throw new Error(`${folder}: ${managed ? 'extension.json id' : 'package name'} must be a lowercase extension id`)
    if (dir.split(sep).pop() !== id) throw new Error(`${folder}: folder name must equal the ${managed ? 'extension.json id' : 'package name'} ${id}`)
    if (ids.includes(id)) throw new Error(`${folder}: duplicate package name ${id}`)
    const target = join(out, id)
    const paths = new Set(source ? packFiles(dir) : [])
    paths.delete('package.json')
    // The package icon ships even when `files` leaves it out; verify-dist checks it is there.
    if (!managed && typeof source.icon === 'string' && existsSync(join(dir, source.icon))) paths.add(source.icon.replace(/^\.\//, ''))
    if (managed) {
      paths.add(MANIFEST_FILE)
      for (const path of manifestReferences(raw, { exists: path => existsSync(join(dir, path)), listDir: path => listFiles(join(dir, path)) })) paths.add(path)
    }
    for (const path of [...paths].sort()) {
      const from = join(dir, path), to = join(target, path)
      const stat = lstatSync(from)
      if (!stat.isFile()) throw new Error(`${folder}/${path}: not a regular file (symlinks are not shipped)`)
      if (stat.mode & 0o111) notices.push(`${folder}/${path}: executable bit dropped (shipped as 0644)`)
      mkdirSync(dirname(to), { recursive: true })
      copyFileSync(from, to)
      chmodSync(to, 0o644)
    }
    if (!existsSync(join(target, 'README.md'))) notices.push(`${folder}: no README.md in the published files`)
    mkdirSync(target, { recursive: true })
    if (!managed) {
      writeFileSync(join(target, 'package.json'), JSON.stringify(normalizedManifest(source), null, 2) + '\n', { mode: 0o644 })
      chmodSync(join(target, 'package.json'), 0o644)
    }
    ids.push(id)
  }
  ids.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  writeFileSync(join(out, 'index.json'), JSON.stringify({ extensions: ids }, null, 2) + '\n', { mode: 0o644 })
  chmodSync(join(out, 'index.json'), 0o644)
  for (const notice of notices) log(`notice: ${notice}`)
  log(`staged ${ids.length} package(s) into ${relative(root, out) || out}`)
  return { ids, notices }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const at = process.argv.indexOf('--out')
  try { stage(at > 0 ? { out: resolve(process.argv[at + 1]) } : {}) }
  catch (error) { console.error(`stage-dist: ${error.message}`); process.exit(1) }
}
