// 内置插件：3D 小松鼠拿话筒唱歌（chibi 萌系，参考用户提供的插画/3D 渲染图）。
// Canvas 2D 伪 3D（柔和渐变 + 高光 + 投影），零外部资源 / 零 WebGL，桌面/移动/车机通吃。
// · 唱歌：嘴部张合由音频振幅驱动；前奏（第一行歌词之前）只做"倾听"口型，不唱。
// · 布局：由宿主底部 tab 决定——「播放」= 松鼠 + 歌名；「歌词」= 松鼠 + 右侧同步歌词卡片。
import type { MotionMode, PluginController, PluginContext, PluginFactory, PluginManifest } from './types'

export const manifest: PluginManifest = {
  id: 'official.squirrel-singer',
  name: '松鼠歌手',
  description: '3D 小松鼠拿着话筒唱歌',
  version: '1.2.0',
  author: 'Sonrai',
  license: 'MIT',
  sdk: '^1.0.0',
  engine: { webgl: 'none' },
  capabilities: ['assets', 'raf', 'audio-analysis', 'storage', 'lyrics'],
  slots: ['stage', 'overlay'],
  media: 'music',
  icon: 'sparkle',
  defaults: { sensitivity: 1, showInfo: true },
}

const TAU = Math.PI * 2
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))

export const create: PluginFactory = (ctx) => new SquirrelController(ctx)

class SquirrelController implements PluginController {
  private ctx: PluginContext
  private canvas: HTMLCanvasElement | null = null
  private wrap: HTMLDivElement | null = null
  private info: HTMLDivElement | null = null
  private lyricPanel: HTMLDivElement | null = null
  private lyricLines: HTMLDivElement | null = null
  private stopRaf: (() => void) | null = null
  private t = 0
  private mouth = 0        // 平滑后的张嘴幅度
  private energy = 0       // 平滑后的整体能量
  private lastContent = ''
  private w = 0
  private h = 0
  private dpr = 1
  private motion: MotionMode = 'full'
  private visible = true
  private lyricIndex = -1
  private lyricKey = ''
  private view: 'play' | 'lyrics' = 'play'

  constructor(ctx: PluginContext) { this.ctx = ctx }

  mount(container: HTMLElement, ctx: PluginContext): void {
    this.ctx = ctx
    this.motion = ctx.motion()
    this.view = ctx.getState().view

    const wrap = document.createElement('div')
    wrap.className = 'srp-squirrel'
    wrap.dataset.view = this.view

    // 主列：松鼠 canvas + 歌名/歌手
    const main = document.createElement('div')
    main.className = 'srp-main'
    const canvas = document.createElement('canvas')
    canvas.className = 'srp-squirrel-canvas'
    canvas.setAttribute('role', 'img')
    canvas.setAttribute('aria-label', '小松鼠歌手正在唱歌')
    const info = document.createElement('div')
    info.className = 'srp-squirrel-info'
    main.append(canvas, info)

    // 歌词卡片：独立背景，仅「歌词」视图显示
    const lyricPanel = document.createElement('div')
    lyricPanel.className = 'srp-lyrics-panel'
    const lyricTitle = document.createElement('div')
    lyricTitle.className = 'srp-lyrics-head'
    lyricTitle.textContent = '♪ 同步歌词'
    const lyricLines = document.createElement('div')
    lyricLines.className = 'srp-lyrics-lines'
    lyricPanel.append(lyricTitle, lyricLines)

    wrap.append(main, lyricPanel)
    container.append(wrap)
    this.wrap = wrap; this.canvas = canvas; this.info = info
    this.lyricPanel = lyricPanel; this.lyricLines = lyricLines
    this.applyView()
    this.resize(container.clientWidth || 800, container.clientHeight || 600, ctx)

    this.stopRaf = ctx.raf((t) => this.frame(t))
    const off = ctx.on('visibilitychange', (v) => { this.visible = v !== false })
    ;(this as unknown as { _offVis?: () => void })._offVis = off
    this.renderInfo()
    this.renderLyrics()
  }

  private applyView(): void {
    if (!this.wrap) return
    this.wrap.dataset.view = this.view
    if (this.info) (this.info as HTMLElement).style.display = (this.ctx.config().showInfo === false) ? 'none' : ''
    // 尺寸随视图变化重新计算（歌词卡片会压缩 canvas 宽度）
    const host = this.canvas?.parentElement?.parentElement
    if (host) this.resize(host.clientWidth, host.clientHeight, this.ctx)
  }

  update(ctx: PluginContext, changed: ReadonlySet<keyof ReturnType<PluginContext['getState']> | 'config'>): void {
    if (changed.has('view')) {
      this.view = ctx.getState().view
      this.applyView()
    }
    if (changed.has('config')) this.applyView()
    if (changed.has('contentKey')) {
      this.lastContent = ctx.getState().contentKey
      this.t = 0
      this.lyricIndex = -1
      this.lyricKey = ''
    }
    if (changed.has('config') || changed.has('title') || changed.has('artist') || changed.has('contentKey')) this.renderInfo()
    if (changed.has('lyricsReady') || changed.has('contentKey') || changed.has('positionSec') || changed.has('view')) this.renderLyrics()
  }

  onEvent(event: string): void {
    if (event === 'trackchange') { this.t = 0; this.lyricIndex = -1; this.lyricKey = '' }
  }

  resize(_width: number, _height: number, _ctx: PluginContext): void {
    // 显示尺寸完全交给 CSS（width/height:100%）；backing store 在 frame() 里按实际渲染尺寸同步，
    // 这样歌词视图网格列变窄时 canvas 不会残留旧的固定像素宽度而溢出。
    this.syncSize()
  }

  /** 按 canvas 实际渲染尺寸同步像素缓冲（分辨率），不改显示尺寸。 */
  private syncSize(): void {
    if (!this.canvas) return
    const w = this.canvas.clientWidth || this.canvas.parentElement?.clientWidth || 800
    const h = this.canvas.clientHeight || this.canvas.parentElement?.clientHeight || 600
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    if (w === this.w && h === this.h && dpr === this.dpr) return
    this.w = w; this.h = h; this.dpr = dpr
    this.canvas.width = Math.max(1, Math.floor(w * dpr))
    this.canvas.height = Math.max(1, Math.floor(h * dpr))
  }

  destroy(): void {
    this.stopRaf?.(); this.stopRaf = null
    ;(this as unknown as { _offVis?: () => void })._offVis?.()
    this.wrap?.remove()
    this.canvas = null; this.wrap = null; this.info = null
    this.lyricPanel = null; this.lyricLines = null
  }

  private renderInfo(): void {
    if (!this.info) return
    const s = this.ctx.getState()
    const title = document.createElement('div')
    title.className = 'srp-squirrel-title'
    title.textContent = s.title || '未在播放'
    const artist = document.createElement('div')
    artist.className = 'srp-squirrel-artist'
    artist.textContent = s.artist || '松鼠歌手 · 待机中'
    this.info.replaceChildren(title, artist)
  }

  /** 当前歌词行索引（按 positionSec 与 offsetMs 计算）。 */
  private currentLyricIndex(state: ReturnType<PluginContext['getState']>): number {
    const ly = this.ctx.lyrics()
    if (!ly?.synced || !ly.lines.length) return -1
    const eff = state.positionSec * 1000 - ly.offsetMs
    let idx = -1
    for (const l of ly.lines) { if (l.startMs <= eff) idx++ }
    return idx
  }

  private renderLyrics(): void {
    if (!this.lyricPanel || !this.lyricLines) return
    const s = this.ctx.getState()
    if (this.view !== 'lyrics' || !s.lyricsReady) {
      this.lyricPanel.style.visibility = 'hidden'
      return
    }
    this.lyricPanel.style.visibility = 'visible'
    const key = s.contentKey
    if (key !== this.lyricKey) {
      this.lyricKey = key
      this.lyricLines.replaceChildren()
      const ly = this.ctx.lyrics()
      if (!ly) {
        const empty = document.createElement('div')
        empty.className = 'srp-lyric-empty'
        empty.textContent = '此曲目暂无歌词'
        this.lyricLines.append(empty)
      } else if (!ly.synced) {
        const plain = document.createElement('div')
        plain.className = 'srp-lyric-plain'
        plain.textContent = ly.plain || ''
        this.lyricLines.append(plain)
      } else {
        ly.lines.forEach((line) => {
          const el = document.createElement('div')
          el.className = 'srp-lyric-line'
          el.textContent = line.text || '·'
          this.lyricLines!.append(el)
        })
      }
    }
    const idx = this.currentLyricIndex(s)
    if (idx !== this.lyricIndex) {
      this.lyricIndex = idx
      const rows = this.lyricLines.querySelectorAll('.srp-lyric-line')
      rows.forEach((el, i) => {
        el.classList.toggle('cur', i === idx)
        el.classList.toggle('past', i < idx)
      })
      const cur = rows[idx] as HTMLElement | undefined
      if (cur && this.lyricLines) {
        const target = cur.offsetTop - this.lyricLines.clientHeight / 2 + cur.clientHeight / 2
        this.lyricLines.scrollTo({ top: Math.max(0, target), behavior: this.motion === 'reduced' ? 'auto' : 'smooth' })
      }
    }
  }

  // ---------- 动画主循环 ----------
  private frame(time: number): void {
    if (!this.canvas || !this.visible) return
    this.syncSize()
    this.motion = this.ctx.motion()
    const c = this.canvas.getContext('2d')
    if (!c) return
    const s = this.ctx.getState()
    const cfg = this.ctx.config()
    const sens = clamp(Number(cfg.sensitivity) || 1, 0.2, 3)
    const dt = Math.min(0.05, (time - (this._last || time)) / 1000)
    this._last = time

    // 前奏判定：有同步歌词且尚未到第一行 → 只倾听不唱；无歌词/前奏结束 → 跟随音频唱。
    const inIntro = s.playing && s.lyricsReady && s.firstLyricMs > 0 && (s.positionSec * 1000) < s.firstLyricMs - 350
    let raw = 0
    if (s.playing && this.motion !== 'static') raw = this.ctx.amplitude() * sens
    const targetMouth = s.playing && !inIntro ? clamp(raw * 1.7, 0, 1) : 0
    const speed = this.motion === 'static' ? 0 : s.rate || 1
    this.t += dt * speed
    this.mouth += (targetMouth - this.mouth) * Math.min(1, dt * 14)
    this.energy += (clamp(raw, 0, 1) - this.energy) * Math.min(1, dt * 6)

    const cw = this.w, ch = this.h
    const scale = Math.min(cw / 560, ch / 600, 1.2)
    c.save()
    c.scale(this.dpr, this.dpr)
    c.clearRect(0, 0, cw, ch)

    this.drawStage(c, cw, ch, scale)

    const cx = cw / 2
    const baseY = ch * 0.8
    const bodyR = 112 * scale
    const bounce = s.playing && this.motion !== 'static' ? Math.sin(this.t * 5) * (2 + this.energy * 8) * scale : 0
    const cy = baseY - bodyR - bounce

    this.drawTail(c, cx + bodyR * 0.7, cy + bodyR * 0.28, bodyR, scale)
    this.drawBody(c, cx, cy, bodyR, s.playing)
    this.drawHead(c, cx, cy - bodyR * 1.02, bodyR, scale, inIntro)
    this.drawArmsMic(c, cx, cy, bodyR, scale, s.playing, inIntro)

    if (s.playing && !inIntro && this.motion === 'full' && this.energy > 0.1) this.drawNotes(c, cx, cy, bodyR, scale)

    c.restore()
    if (s.playing && !inIntro && this.motion !== 'static' && this.energy > 0.12) this.sparkleUI()
  }
  private _last = 0

  // ---------- 绘制部件（全部渐变模拟体积光） ----------
  private drawStage(c: CanvasRenderingContext2D, w: number, h: number, scale: number): void {
    const g = c.createRadialGradient(w / 2, h * 0.42, 10, w / 2, h * 0.45, Math.max(w, h) * 0.7)
    g.addColorStop(0, 'rgba(255,195,120,0.24)')
    g.addColorStop(0.45, 'rgba(255,140,60,0.08)')
    g.addColorStop(1, 'rgba(0,0,0,0)')
    c.fillStyle = g; c.fillRect(0, 0, w, h)
    c.save()
    c.translate(w / 2, h * 0.87)
    c.scale(1, 0.25)
    const floor = c.createRadialGradient(0, 0, 10, 0, 0, 300 * scale)
    floor.addColorStop(0, 'rgba(255,170,90,0.28)')
    floor.addColorStop(1, 'rgba(255,170,90,0)')
    c.fillStyle = floor
    c.beginPath(); c.arc(0, 0, 300 * scale, 0, TAU); c.fill()
    c.restore()
  }

  private drawTail(c: CanvasRenderingContext2D, x: number, y: number, r: number, scale: number): void {
    const sway = this.motion === 'static' ? 0 : Math.sin(this.t * 2.2) * (0.08 + this.energy * 0.16)
    c.save(); c.translate(x, y); c.rotate(sway)
    const g = c.createLinearGradient(r * 0.2, r * 0.9, r * 1.5, -r * 0.7)
    g.addColorStop(0, '#a85a18'); g.addColorStop(0.4, '#cd7c30')
    g.addColorStop(0.75, '#ea9e55'); g.addColorStop(1, '#f7c98c')
    c.fillStyle = g
    c.beginPath()
    c.moveTo(0, r * 0.4)
    c.bezierCurveTo(r * 0.85, r * 0.75, r * 1.35, r * 0.95, r * 1.5, r * 0.3)
    c.bezierCurveTo(r * 1.62, -r * 0.25, r * 1.15, -r * 0.8, r * 0.72, -r * 0.5)
    c.bezierCurveTo(r * 0.95, -r * 0.2, r * 0.95, r * 0.12, r * 0.5, r * 0.28)
    c.closePath(); c.fill()
    c.strokeStyle = 'rgba(255,228,186,0.45)'; c.lineWidth = r * 0.08; c.lineCap = 'round'
    c.beginPath(); c.moveTo(r * 1.02, r * 0.5); c.quadraticCurveTo(r * 1.42, r * 0.22, r * 1.28, -r * 0.28); c.stroke()
    c.strokeStyle = 'rgba(120,60,20,0.18)'; c.lineWidth = r * 0.05
    c.beginPath(); c.moveTo(r * 0.86, r * 0.62); c.quadraticCurveTo(r * 1.25, r * 0.45, r * 1.38, r * 0.12); c.stroke()
    c.restore()
  }

  private drawBody(c: CanvasRenderingContext2D, x: number, y: number, r: number, playing: boolean): void {
    const g = c.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r * 1.3)
    g.addColorStop(0, '#f2b475'); g.addColorStop(0.55, '#cd7c30'); g.addColorStop(1, '#824613')
    c.fillStyle = g
    c.beginPath(); c.ellipse(x, y, r * 0.84, r * 0.96, 0, 0, TAU); c.fill()
    const belly = c.createRadialGradient(x - r * 0.12, y + r * 0.18, r * 0.1, x, y + r * 0.22, r * 0.78)
    belly.addColorStop(0, '#fff1dc'); belly.addColorStop(1, '#e9bd8a')
    c.fillStyle = belly
    c.beginPath(); c.ellipse(x - r * 0.02, y + r * 0.26, r * 0.54, r * 0.6, 0, 0, TAU); c.fill()
    c.fillStyle = '#9c5418'
    c.beginPath(); c.ellipse(x - r * 0.44, y + r * 0.88, r * 0.26, r * 0.14, 0, 0, TAU); c.fill()
    c.beginPath(); c.ellipse(x + r * 0.44, y + r * 0.88, r * 0.26, r * 0.14, 0, 0, TAU); c.fill()
    if (playing && this.motion !== 'static') {
      c.strokeStyle = `rgba(255,225,180,${0.1 + this.energy * 0.22})`
      c.lineWidth = 3
      c.beginPath(); c.ellipse(x, y + r * 0.22, r * (0.54 + this.energy * 0.05), r * (0.6 + this.energy * 0.05), 0, 0, TAU); c.stroke()
    }
  }

  private drawHead(c: CanvasRenderingContext2D, x: number, y: number, r: number, scale: number, inIntro: boolean): void {
    const headR = r * 0.86 // 大头萌系比例
    for (const s of [-1, 1]) {
      c.fillStyle = '#a95b1c'
      c.beginPath(); c.ellipse(x + s * headR * 0.62, y - headR * 0.86, headR * 0.3, headR * 0.44, s * 0.28, 0, TAU); c.fill()
      c.fillStyle = '#f0b28a'
      c.beginPath(); c.ellipse(x + s * headR * 0.62, y - headR * 0.86, headR * 0.15, headR * 0.27, s * 0.28, 0, TAU); c.fill()
    }
    const g = c.createRadialGradient(x - headR * 0.35, y - headR * 0.4, headR * 0.1, x, y, headR * 1.25)
    g.addColorStop(0, '#ffcf92'); g.addColorStop(0.5, '#e09a55'); g.addColorStop(1, '#9c5720')
    c.fillStyle = g
    c.beginPath(); c.arc(x, y, headR, 0, TAU); c.fill()
    const muzzle = c.createRadialGradient(x, y + headR * 0.36, headR * 0.08, x, y + headR * 0.38, headR * 0.72)
    muzzle.addColorStop(0, '#fff4e2'); muzzle.addColorStop(1, '#f0ceab')
    c.fillStyle = muzzle
    c.beginPath(); c.ellipse(x, y + headR * 0.38, headR * 0.62, headR * 0.46, 0, 0, TAU); c.fill()
    c.fillStyle = 'rgba(240,120,110,0.32)'
    for (const s of [-1, 1]) { c.beginPath(); c.ellipse(x + s * headR * 0.5, y + headR * 0.3, headR * 0.16, headR * 0.1, 0, 0, TAU); c.fill() }

    const eyeY = y + headR * 0.02
    for (const s of [-1, 1]) {
      const ex = x + s * headR * 0.36
      const er = headR * (this.mouth > 0.45 ? 0.19 : 0.24)
      c.fillStyle = '#fffdf8'
      c.beginPath(); c.ellipse(ex, eyeY, er * 0.92, er, 0, 0, TAU); c.fill()
      const iris = c.createRadialGradient(ex, eyeY + er * 0.1, er * 0.15, ex, eyeY, er * 0.95)
      iris.addColorStop(0, '#5a3620'); iris.addColorStop(0.7, '#2c170d'); iris.addColorStop(1, '#160a04')
      c.fillStyle = iris
      c.beginPath(); c.ellipse(ex, eyeY + er * 0.04, er * 0.7, er * 0.82, 0, 0, TAU); c.fill()
      c.fillStyle = 'rgba(255,255,255,0.95)'
      c.beginPath(); c.arc(ex - er * 0.28, eyeY - er * 0.32, er * 0.3, 0, TAU); c.fill()
      c.beginPath(); c.arc(ex + er * 0.3, eyeY + er * 0.28, er * 0.12, 0, TAU); c.fill()
      c.strokeStyle = '#3a2010'; c.lineWidth = 2.4 * scale; c.lineCap = 'round'
      c.beginPath(); c.arc(ex, eyeY, er * 1.02, Math.PI * 1.08, Math.PI * 1.92); c.stroke()
    }
    if (inIntro) {
      c.strokeStyle = 'rgba(90,50,20,0.5)'; c.lineWidth = 2.4 * scale
      for (const s of [-1, 1]) {
        c.beginPath(); c.arc(x + s * headR * 0.36, eyeY - headR * 0.32, headR * 0.14, Math.PI * 1.1, Math.PI * 1.9); c.stroke()
      }
    }

    c.fillStyle = '#7a3f18'
    c.beginPath(); c.moveTo(x - headR * 0.09, y + headR * 0.28); c.lineTo(x + headR * 0.09, y + headR * 0.28); c.lineTo(x, y + headR * 0.39); c.closePath(); c.fill()

    const my = y + headR * 0.55
    const open = this.mouth * headR * 0.3
    c.strokeStyle = '#5a2a12'; c.lineWidth = 2.6 * scale; c.lineCap = 'round'
    c.beginPath(); c.moveTo(x - headR * 0.14, my); c.quadraticCurveTo(x, my + headR * 0.08, x + headR * 0.14, my); c.stroke()
    if (open > 2) {
      c.fillStyle = '#7e2a2a'
      c.beginPath(); c.ellipse(x, my + open * 0.4, headR * 0.19, open, 0, 0, TAU); c.fill()
      c.fillStyle = '#ff93a0'
      c.beginPath(); c.ellipse(x, my + open * 0.9, headR * 0.12, open * 0.5, 0, 0, TAU); c.fill()
      c.fillStyle = '#fffdf6'
      const tw = headR * 0.075, th = Math.min(headR * 0.12, open * 0.75 + headR * 0.04)
      c.beginPath(); typeof c.roundRect === 'function' ? c.roundRect(x - tw - 1, my - th * 0.2, tw * 2 + 2, th, 2) : c.rect(x - tw - 1, my - th * 0.2, tw * 2 + 2, th)
      c.fill()
      c.strokeStyle = 'rgba(160,120,90,0.6)'; c.lineWidth = 1
      c.beginPath(); c.moveTo(x, my - th * 0.2); c.lineTo(x, my - th * 0.2 + th); c.stroke()
    } else {
      c.fillStyle = 'rgba(255,253,246,0.92)'
      const tw = headR * 0.06, th = headR * 0.07
      c.beginPath(); c.rect(x - tw - 0.5, my - th * 0.5, tw * 2 + 1, th); c.fill()
      c.strokeStyle = 'rgba(160,120,90,0.5)'; c.lineWidth = 0.8
      c.beginPath(); c.moveTo(x, my - th * 0.5); c.lineTo(x, my + th * 0.5); c.stroke()
    }
    c.strokeStyle = 'rgba(110,70,35,0.45)'; c.lineWidth = 1.4 * scale
    for (const s of [-1, 1]) {
      for (let i = -1; i <= 1; i++) {
        c.beginPath(); c.moveTo(x + s * headR * 0.4, my + i * headR * 0.06)
        c.quadraticCurveTo(x + s * headR * 0.78, my + i * headR * 0.1, x + s * headR * 1.0, my + i * headR * 0.16 - 0.04 * headR)
        c.stroke()
      }
    }
  }

  private drawArmsMic(c: CanvasRenderingContext2D, x: number, y: number, r: number, scale: number, playing: boolean, inIntro: boolean): void {
    const sway = this.motion === 'static' ? 0 : Math.sin(this.t * 2) * (playing && !inIntro ? 0.1 : 0.025)
    const mx = x + r * 0.4, my = y - r * 0.5
    c.save(); c.translate(mx, my); c.rotate(-0.42 + sway * 0.4)
    const handle = c.createLinearGradient(-r * 0.09, 0, r * 0.09, 0)
    handle.addColorStop(0, '#40444b'); handle.addColorStop(0.45, '#cfd3d9'); handle.addColorStop(1, '#33363c')
    c.fillStyle = handle
    c.beginPath()
    if (typeof c.roundRect === 'function') c.roundRect(-r * 0.085, -r * 0.02, r * 0.17, r * 0.66, r * 0.08)
    else c.rect(-r * 0.085, -r * 0.02, r * 0.17, r * 0.66)
    c.fill()
    c.fillStyle = '#d98f47'
    c.beginPath(); c.ellipse(0, r * 0.34, r * 0.16, r * 0.15, 0, 0, TAU); c.fill()
    c.fillStyle = '#eaa55e'
    c.beginPath(); c.ellipse(-r * 0.03, r * 0.3, r * 0.1, r * 0.09, 0, 0, TAU); c.fill()
    const head = c.createRadialGradient(-r * 0.05, -r * 0.2, r * 0.03, 0, -r * 0.22, r * 0.22)
    head.addColorStop(0, '#f2f4f6'); head.addColorStop(0.6, '#9aa1ab'); head.addColorStop(1, '#42464e')
    c.fillStyle = head
    c.beginPath(); c.arc(0, -r * 0.22, r * 0.19, 0, TAU); c.fill()
    c.strokeStyle = 'rgba(255,255,255,0.32)'; c.lineWidth = 1
    for (let i = -2; i <= 2; i++) { c.beginPath(); c.moveTo(-r * 0.15, -r * 0.22 + i * r * 0.055); c.lineTo(r * 0.15, -r * 0.22 + i * r * 0.055); c.stroke() }
    c.restore()

    c.save(); c.translate(x + r * 0.55, y + r * 0.1); c.rotate(-0.6 + sway)
    const arm = c.createLinearGradient(0, 0, r * 0.3, r * 0.3)
    arm.addColorStop(0, '#dd9249'); arm.addColorStop(1, '#9c5720')
    c.fillStyle = arm
    c.beginPath(); c.ellipse(r * 0.12, r * 0.2, r * 0.17, r * 0.32, -0.5, 0, TAU); c.fill()
    c.restore()

    c.save()
    if (inIntro) { c.translate(x - r * 0.18, y + r * 0.42); c.rotate(0.15) }
    else { c.translate(x - r * 0.5, y + r * 0.2); c.rotate(0.5 - sway * 1.4) }
    c.fillStyle = '#cf843c'
    c.beginPath(); c.ellipse(0, 0, r * 0.16, r * 0.3, 0.3, 0, TAU); c.fill()
    c.fillStyle = '#eaa55e'
    c.beginPath(); c.ellipse(-r * 0.02, -r * 0.02, r * 0.1, r * 0.18, 0.3, 0, TAU); c.fill()
    c.restore()
  }

  private drawNotes(c: CanvasRenderingContext2D, x: number, y: number, r: number, scale: number): void {
    const n = Math.min(4, 1 + Math.floor(this.energy * 4))
    for (let i = 0; i < n; i++) {
      const p = ((this.t * 0.6 + i / n) % 1)
      const nx = x + r * (1.1 + p * 1.1)
      const ny = y - r * (0.7 + p * 1.7)
      c.globalAlpha = (1 - p) * 0.75
      c.fillStyle = i % 2 ? '#ffd166' : '#ff8fa3'
      c.font = `${(20 + 10 * scale) * (1 - p * 0.35)}px serif`
      c.fillText(i % 2 ? '♪' : '♫', nx, ny)
    }
    c.globalAlpha = 1
  }

  private sparkleUI(): void {
    if (!this.wrap) return
    this.wrap.style.setProperty('--srp-glow', String(0.25 + this.energy * 0.5))
  }
}
