// 确定性 ZIP 写入器：固定文件时间戳与排序，保证相同内容 → 相同 sha256。
// 用于插件打包（本地与 CI 得到一致产物，索引里的 sha256 才可信）。
// 实现 ZIP store 模式（不压缩，插件包本身体积小且便于校验）。
import zlib from 'node:zlib'

// 固定 DOS 时间：1980-01-01 00:00:00（ZIP 允许的最早时间）
const DOS_TIME = 0
const DOS_DATE = 0x0021 // 1980-01-01

function crc32(buf) {
  let c = ~0
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xEDB88320 & -(c & 1))
  }
  return (~c) >>> 0
}

function u16(v) { const b = Buffer.alloc(2); b.writeUInt16LE(v, 0); return b }
function u32(v) { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0, 0); return b }

/**
 * 生成确定性 zip 的 Buffer。
 * @param files [{ name: string, data: Buffer }]，name 为包内相对路径（用 / 分隔）
 * @param opts  { deflate?: boolean } 默认 store（不压缩）
 */
export function makeZip(files, opts = {}) {
  const deflate = !!opts.deflate
  const sorted = [...files].filter((f) => !f.data || f.data.length >= 0).sort((a, b) => a.name.localeCompare(b.name, 'en'))
  const locals = []
  const centrals = []
  let offset = 0

  for (const f of sorted) {
    const nameBuf = Buffer.from(f.name, 'utf8')
    const crc = crc32(f.data)
    const raw = deflate ? zlib.deflateRawSync(f.data, { level: 9 }) : f.data
    const method = deflate ? 8 : 0

    const local = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0), u16(method), u16(DOS_TIME), u16(DOS_DATE),
      u32(crc), u32(raw.length), u32(f.data.length), u16(nameBuf.length), u16(0), nameBuf, raw,
    ])
    locals.push(local)

    const central = Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(0), u16(method), u16(DOS_TIME), u16(DOS_DATE),
      u32(crc), u32(raw.length), u32(f.data.length), u16(nameBuf.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset), nameBuf,
    ])
    centrals.push(central)
    offset += local.length
  }

  const centralBuf = Buffer.concat(centrals)
  const end = Buffer.concat([
    u32(0x06054b50), u16(0), u16(0), u16(sorted.length), u16(sorted.length),
    u32(centralBuf.length), u32(offset), u16(0),
  ])
  return Buffer.concat([...locals, centralBuf, end])
}
