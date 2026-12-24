#!/usr/bin/env node
// Bump the release version in structured sources and current-release links.
// Release prose (doc/RELEASE.md and the README summary) still needs a human edit.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

const root = path.resolve(import.meta.dirname, '..')
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const next = args.find((arg) => !arg.startsWith('--'))
const semver = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/
if (!next || !semver.test(next)) {
  console.error('Usage: node tools/bump-version.mjs <x.y.z> [--dry-run]')
  process.exit(2)
}

const file = (name) => path.join(root, name)
const read = (name) => fs.readFileSync(file(name), 'utf8')
const manifest = JSON.parse(read('src/plugin/komari-plugin.json'))
const prev = manifest.version
if (!semver.test(prev)) throw new Error(`Invalid current version: ${prev}`)
if (next === prev) {
  console.log(`Version is already ${prev}.`)
  process.exit(0)
}
const changed = []
function edit(name, transform) {
  const before = read(name)
  const after = transform(before)
  if (after === before) return before
  if (!dryRun) fs.writeFileSync(file(name), after)
  changed.push(name)
  return after
}
function once(text, from, to, label) {
  if (!text.includes(from)) throw new Error(`Pattern not found (${label}): ${from}`)
  return text.replace(from, to)
}

edit('vcpkg.json', (text) => once(text, `"version-semver": "${prev}"`, `"version-semver": "${next}"`, 'vcpkg version'))
edit('src/plugin/komari-plugin.json', (text) => once(text, `"version": "${prev}"`, `"version": "${next}"`, 'plugin manifest version'))
edit('src/plugin/lib/catalog.js', (text) => {
  const match = text.match(/2: Object\.freeze\(\[([^\]]*)\]\)/)
  if (!match) throw new Error('catalog schema 2 version list not found')
  const versions = [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1])
  if (versions.includes(next)) return text
  if (!versions.includes(prev)) throw new Error(`catalog does not list ${prev}`)
  return text.replace(match[0], match[0].replace(`'${prev}'`, `'${prev}', '${next}'`))
})
edit('doc/result.schema.json', (text) => {
  let out = text.replace(/Komari PatchKit [0-9.]+ · PATCHKIT\/1 & PATCHKIT\/2/, `Komari PatchKit ${next} · PATCHKIT/1 & PATCHKIT/2`)
  let replaced = false
  out = out.replace(/("collector_version": \{ "enum": \[)([^\]]*)(\] \})/, (_, a, body, c) => {
    if (replaced) return a + body + c
    const versions = [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1])
    if (versions.includes(next)) return a + body + c
    if (!versions.includes(prev)) throw new Error(`schema does not list ${prev}`)
    replaced = true
    return a + body.replace(`, "${prev}"`, `, "${prev}", "${next}"`) + c
  })
  if (!replaced) throw new Error('schema 2 version list not found')
  return out
})

edit('README.md', (text) => {
  let out = text
  out = once(out, `## v${prev} `, `## v${next} `, 'README heading')
  out = out.replaceAll(`[下载 v${prev}](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v${prev})`,
    `[下载 v${next}](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v${next})`)
  out = out.replaceAll(`/releases/download/v${prev}/`, `/releases/download/v${next}/`)
  out = out.replaceAll(`## 安装 v${prev}`, `## 安装 v${next}`)
  out = out.replaceAll(`\`v${prev}/\``, `\`v${next}/\``)
  if (!out.includes(`releases/tag/v${prev})`)) {
    out = out.replace(/^(旧版说明见 )(\[v[^\n]+)$/m,
      `$1[v${prev}](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v${prev})、$2`)
  }
  return out
})

edit('doc/protocol.md', (text) => {
  let out = text
  out = once(out, `本文描述 v${prev}。`, `本文描述 v${next}。`, 'protocol intro')
  out = out.replaceAll(`v${prev} 的 [APT 授权界面]`, `v${next} 的 [APT 授权界面]`)
  out = out.replaceAll(`apt-policy-v${prev}.sh`, `apt-policy-v${next}.sh`)
  out = out.replaceAll(`v${prev} 以 root 远程安装或升级时`, `v${next} 以 root 远程安装或升级时`)
  out = out.replaceAll(`v${prev} 插件接受以下组合`, `v${next} 插件接受以下组合`)
  out = out.replace(/^(\| `PATCHKIT\/2` \| 2 \| )([^|]+)( \|)$/m, (_, a, body, c) => {
    const versions = [...body.matchAll(/`([^`]+)`/g)].map((m) => m[1])
    if (versions.includes(next)) return a + body + c
    return a + body.replace(new RegExp('`' + prev + '`'), `\`${prev}\`、\`${next}\``) + c
  })
  out = out.replace(/v0\.1\.2 至 v[0-9.]+ 正式版插件/, `v0.1.2 至 v${prev} 正式版插件`)
  out = out.replaceAll(`v${prev} 采集器只输出`, `v${next} 采集器只输出`)
  out = out.replaceAll(`\`${prev}\` 数据`, `\`${next}\` 数据`)
  out = out.replace(/v0\.1\.3 至 v[0-9.]+ 继续使用/, `v0.1.3 至 v${next} 继续使用`)
  return out
})

edit('doc/deployment.md', (text) => {
  let out = text
  out = out.replaceAll(`v${prev} 由插件通过 Agent`, `v${next} 由插件通过 Agent`)
  out = out.replaceAll(`下载 v${prev} 的`, `下载 v${next} 的`)
  out = out.replaceAll(`/releases/download/v${prev}/`, `/releases/download/v${next}/`)
  out = out.replaceAll(`/releases/tag/v${prev}`, `/releases/tag/v${next}`)
  out = out.replaceAll(`\`v${prev}/\``, `\`v${next}/\``)
  out = out.replaceAll(`apt-policy-v${prev}.sh`, `apt-policy-v${next}.sh`)
  const esc = (value) => value.replace(/\./g, '\\.')
  const row = out.match(new RegExp(`^\\| \\[v${esc(prev)}\\]\\(https://github\\.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v${esc(next)}\\) \\|.*\\|$`, 'm'))
  if (row && !out.includes(`releases/tag/v${prev}) |`)) {
    const newRow = row[0].replace(`[v${prev}]`, `[v${next}]`)
    const oldRow = newRow.replaceAll(`v${next}`, `v${prev}`)
    out = out.replace(row[0], `${newRow}\n${oldRow}`)
  }
  const bullet = out.match(new RegExp(`^- v${esc(prev)} 使用 .*$`, 'm'))
  if (bullet) {
    const newBullet = bullet[0].replace(`- v${prev} 使用`, `- v${next} 使用`)
    const oldBullet = newBullet.replaceAll(`releases/download/v${next}/`, `releases/download/v${prev}/`)
    out = out.replace(bullet[0], `${oldBullet}\n${newBullet}`)
  }
  return out
})

console.log(`${dryRun ? '[dry-run] ' : ''}Updated ${changed.length} file(s):`)
for (const name of changed) console.log(`  ${name}`)
console.log('Review current-release prose/links (README summary, doc/RELEASE.md) and run the tests.')
