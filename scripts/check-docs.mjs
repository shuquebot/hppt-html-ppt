// Verifies that every English document has a Simplified Chinese counterpart
// with the same heading structure (level + section number), and that both
// files link to each other in their first line. YAML front matter (as in an
// Agent Skills SKILL.md) is skipped, so the switch goes on the line after it.
import { readdirSync, readFileSync, lstatSync, existsSync } from 'node:fs'
import { join, basename } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const skip = new Set(['node_modules', 'target', 'dist', '.git', '.worktrees', '.macos-signing', '.github', 'spikes'])
const problems = []

function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (skip.has(name)) continue
    const path = join(dir, name)
    const stat = lstatSync(path)
    if (stat.isSymbolicLink()) continue
    if (stat.isDirectory()) walk(path)
    else if (name.endsWith('.md') && !name.endsWith('.zh-CN.md')) check(path)
  }
}

function outline(text) {
  return text
    .split('\n')
    .filter((line) => /^#{1,4} /.test(line))
    .map((line) => line.replace(/^(#+) ([0-9.]*).*/, '$1 $2'))
}

function firstLine(text) {
  const lines = text.split('\n')
  if (lines[0] === '---') {
    const end = lines.indexOf('---', 1)
    if (end > 0) return lines[end + 1] ?? ''
  }
  return lines[0]
}

function check(en) {
  const zh = en.replace(/\.md$/, '.zh-CN.md')
  if (!existsSync(zh)) return problems.push(`missing translation: ${zh}`)
  const a = readFileSync(en, 'utf8')
  const b = readFileSync(zh, 'utf8')
  if (!firstLine(a).includes(basename(zh))) problems.push(`no language switch in ${en}`)
  if (!firstLine(b).includes(basename(en))) problems.push(`no language switch in ${zh}`)
  if (outline(a).join('|') !== outline(b).join('|')) problems.push(`heading structure differs: ${en}`)
}

// The standalone skill and decks that inline the runtime also distribute HPPT code.
const license = readFileSync(join(root, 'LICENSE'), 'utf8').trim()
if (!license.startsWith('MIT License') || license.includes('<TBD>')) problems.push('Check the MIT copyright notice')
for (const name of ['skill/hppt/LICENSE', 'spec/hppt-v1.md', 'runtime/hppt-runtime.js',
  'skill/hppt/assets/hppt-runtime.js', 'skill/hppt/assets/template.html']) {
  if (!readFileSync(join(root, name), 'utf8').includes(license)) problems.push('Outdated MIT notice in ' + name)
}

walk(root)
if (problems.length) {
  console.error(problems.join('\n'))
  process.exit(1)
}
console.log('docs: ok')
