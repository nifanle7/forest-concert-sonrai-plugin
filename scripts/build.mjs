#!/usr/bin/env node
// 编译 src/entry.ts → dist/entry.js（浏览器 ESM）。
// 依赖：devDependencies 里的 typescript；本地/CI 先 npm ci（或 npm install）。
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const tsc = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'tsc.cmd' : 'tsc')
if (!fs.existsSync(tsc)) {
  console.error('✗ 找不到本地 typescript，请先运行 npm install（或 npm ci）')
  process.exit(1)
}
execFileSync(tsc, ['-p', 'tsconfig.json'], { stdio: 'inherit' })
// dist/ 里除 entry.js 外只应有空壳 types.js；清理掉非 entry.js 产物，保持发布目录干净
for (const f of fs.readdirSync(path.join(root, 'dist'))) {
  if (f !== 'entry.js') fs.rmSync(path.join(root, 'dist', f), { force: true })
}
console.log('✓ dist/entry.js 已生成')
