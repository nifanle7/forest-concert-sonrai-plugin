#!/usr/bin/env node
// 确定性打包插件 zip：相同内容 → 相同 sha256（供 Release 与官方索引校验）。
// 输入：仓库根 manifest.json + dist/entry.js（npm run build 产物）+ style.css + 可选 assets/
// 输出：扁平 zip（包根目录 = manifest.json + entry.js + style.css + assets/）
// 用法：node scripts/package.mjs [输出目录]
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { makeZip } from './lib/deterministic-zip.mjs'

const outDir = process.argv[2] || 'dist'
fs.mkdirSync(outDir, { recursive: true })
const root = process.cwd()
const m = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))
// manifest.entry 可带查询串（如 entry.js?v=2.0.3）绕过浏览器缓存，
// 但 zip 内必须是服务端认得的真实文件名 entry.js（hasEntry 只认 entry.js / index.html）。
const entryName = (m.entry || 'entry.js').split('?')[0]
const entrySrc = path.join(root, 'dist', entryName)
if (!fs.existsSync(entrySrc)) {
  console.error(`✗ 找不到编译产物 dist/${entryName}，请先运行 npm run build`)
  process.exit(1)
}
const files = [
  { name: 'manifest.json', data: fs.readFileSync(path.join(root, 'manifest.json')) },
  { name: entryName, data: fs.readFileSync(entrySrc) },
]
const styleName = m.style || 'style.css'
if (fs.existsSync(path.join(root, styleName))) {
  files.push({ name: styleName, data: fs.readFileSync(path.join(root, styleName)) })
}
const assetsDir = path.join(root, 'assets')
if (fs.existsSync(assetsDir) && fs.statSync(assetsDir).isDirectory()) {
  for (const a of fs.readdirSync(assetsDir, { recursive: true })) {
    const p = path.join(assetsDir, a)
    if (fs.statSync(p).isFile()) files.push({ name: 'assets/' + a.split(path.sep).join('/'), data: fs.readFileSync(p) })
  }
}
// assets/ 内含 GLB 与 three.js（已压缩的 WebP / minified JS），整体 store 模式即可。
const zip = makeZip(files)
const out = path.join(outDir, `${m.id}-${m.version}.zip`)
fs.writeFileSync(out, zip)
console.log(`${out} ${crypto.createHash('sha256').update(zip).digest('hex')}`)
