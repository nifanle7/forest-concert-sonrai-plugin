#!/usr/bin/env node
// 插件 manifest 校验（与 Sonrai 服务端 internal/plugins.Validate 规则一致）。
// 用法：node scripts/validate-plugin.mjs [manifest.json 路径]
// 退出码 0=通过，1=失败（逐条打印原因）。复制此文件到插件仓库 scripts/validate.mjs 即可用于 CI。
import fs from 'node:fs'
import path from 'node:path'

const file = process.argv[2] || 'manifest.json'
const ALLOWED_CAPS = new Set(['assets', 'raf', 'audio-analysis', 'storage', 'lyrics'])
const ALLOWED_SLOTS = new Set(['stage', 'backdrop', 'overlay', 'headerAction'])
const ALLOWED_MEDIA = new Set(['music', 'audiobook', 'both'])
const ID_RE = /^[a-z0-9._-]+$/

let m
try {
  m = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'))
} catch (e) {
  console.error(`✗ manifest 读取/解析失败: ${e.message}`)
  process.exit(1)
}

const errs = []
const req = (cond, msg) => { if (!cond) errs.push(msg) }

req(typeof m.id === 'string' && ID_RE.test(m.id || ''), 'id 非法：只允许小写字母、数字、. _ -')
req(typeof m.name === 'string' && m.name.trim() !== '', 'name 必填')
req(typeof m.version === 'string' && m.version.trim() !== '', 'version 必填')
const sdk = String(m.sdk || '').replace(/^[\^~v]/, '')
req(sdk === '1.0.0' || sdk.startsWith('1.'), 'sdk 必须为 1.x（如 ^1.0.0）')
req(Array.isArray(m.slots) && m.slots.length > 0, 'slots 至少需要一个')
if (Array.isArray(m.slots)) {
  req(m.slots.includes('stage'), 'slots 必须包含 stage')
  for (const s of m.slots) req(ALLOWED_SLOTS.has(s), `非法插槽 ${JSON.stringify(s)}`)
}
if (Array.isArray(m.capabilities)) {
  for (const c of m.capabilities) req(ALLOWED_CAPS.has(c), `声明了未授权能力 ${JSON.stringify(c)}`)
} else errs.push('capabilities 必须是数组')
req(ALLOWED_MEDIA.has(m.media || 'both'), `media 非法：${JSON.stringify(m.media)}`)
// 闲置顶栏/播放栏收起声明（可选）
if (m.idleChrome !== undefined) {
  const ic = m.idleChrome
  req(ic && typeof ic === 'object' && !Array.isArray(ic), 'idleChrome 必须是对象')
  if (ic && typeof ic === 'object') {
    if (ic.header !== undefined) req(ic.header === 'keep' || ic.header === 'collapse',
      `idleChrome.header 非法：${JSON.stringify(ic.header)}（仅支持 keep / collapse）`)
    if (ic.bottom !== undefined) {
      const ok = ic.bottom === 'keep' ||
        (Number.isInteger(ic.bottom) && ic.bottom >= 0 && ic.bottom <= 300)
      req(ok, `idleChrome.bottom 非法：${JSON.stringify(ic.bottom)}（仅支持 keep 或 0..300 整数）`)
    }
  }
}

req(typeof (m.icon || '') === 'string' && m.icon !== '', 'icon 必填（内置图标名，如 sparkle/disc）')
// 包内资源检查（相对 manifest 所在目录）
const dir = path.dirname(path.resolve(file))
const entry = (m.entry || 'entry.js').split('?')[0] // 去掉缓存用的查询串
// 仓库形态：源码 src/entry.ts，编译产物 dist/entry.js；兼容已打包目录（根目录直接有 entry.js）。
const entryOK = fs.existsSync(path.join(dir, 'dist', entry)) ||
  fs.existsSync(path.join(dir, entry)) ||
  fs.existsSync(path.join(dir, 'dist', 'entry.js')) ||
  fs.existsSync(path.join(dir, 'src', entry.replace(/\.js$/, '.ts'))) ||
  fs.existsSync(path.join(dir, 'src', 'entry.ts'))
req(entryOK, `缺少入口文件（dist/${entry} 或 src/entry.ts）`)
if (m.style) req(fs.existsSync(path.join(dir, m.style)), `缺少样式文件 ${m.style}`)

if (errs.length) {
  console.error(`✗ ${file} 校验失败（${errs.length} 项）：`)
  errs.forEach((e) => console.error('  - ' + e))
  process.exit(1)
}
console.log(`✓ ${file} 校验通过：${m.id} v${m.version}`)
