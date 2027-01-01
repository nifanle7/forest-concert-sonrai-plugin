// 森林音乐会插件（official.forest-concert）—— 森林主题音乐可视化舞台。
// 加载包内 squirrel-singer.glb，用音频频谱驱动一场有景深、有灯光、有情绪起伏的演出：
//   · 四层舞台：动态夜色远景 / 漂浮散景 / 3D 圆舞台+体积光锥 / 前景暗角+分层粒子
//   · 音频可视化：frequencies() 分频（bass/mid/treble）+ 节拍检测，驱动灯光/频谱/粒子
//   · 表演：点头/弹性/尾巴摇摆/杯子举起/小幅运镜；mouth_open 张嘴、blink 眨眼
//   · 布局与配色：状态机连续插值，有/无歌词、有/无底部栏切换时构图与配色平滑过渡
//   · 车机：默认 full 不降级，仅实测帧率持续偏低才动态降档（核心表达不砍）
// CSP 兼容：遮蔽 createImageBitmap 迫使 GLTFLoader 用 TextureLoader（img-src blob: 允许）。
import type { MotionMode, PluginController, PluginContext, PluginFactory, PluginManifest } from './types'

export const manifest: PluginManifest = {
  id: 'official.forest-concert',
  name: '森林音乐会',
  description: '3D 小松鼠的森林星光演唱会 · 音乐可视化舞台',
  version: '3.4.0',
  author: 'Sonrai',
  license: 'MIT',
  sdk: '^1.0.0',
  engine: { webgl: 'webgl' },
  capabilities: ['assets', 'raf', 'audio-analysis', 'storage', 'lyrics'],
  slots: ['stage', 'overlay'],
  media: 'music',
  icon: 'sparkle',
  defaults: { sensitivity: 1, showInfo: true, spectrum: true, particles: 1, carHQ: true, leadAnimal: 'squirrel', moodDetect: true, melancholyMode: true, ambientMode: true },
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
const easeApproach = (cur: number, target: number, dt: number, speed: number) => cur + (target - cur) * Math.min(1, dt * speed)

type Quality = 'full' | 'reduced' | 'static'
/** 歌曲情绪模式：欢快默认 / 纯音乐氛围 / 忧伤 */
type Mood = 'lively' | 'ambient' | 'melancholy'

/** 按歌名/歌手/歌词推断歌曲情绪（纯前端启发式，零模型改动）。 */
function detectMood(title: string, artist: string, lyrics: { synced: boolean; lines: { text: string }[] } | null, lyricsReady: boolean): Mood {
  const text = `${title} ${artist}`.toLowerCase()
  // 纯音乐：标题/歌手明确标注 instrumental / 纯音乐 / 伴奏 / 钢琴版 / 轻音乐 / bgm 等
  if (/instrumental|纯音乐|纯音|伴奏|bgm|no ?vocal|off ?vocal|钢琴版|钢琴曲|吉他版|小提琴|轻音乐|soundtrack|ost|纯器乐|演奏曲/i.test(text)) return 'ambient'
  // 忧伤：标题含悲伤意象词（优先级高于"无歌词=纯音乐"，避免误判）
  if (/sad|忧伤|悲伤|悲|遗憾|泪|哭|离去|离别|思念|错过|letting go|goodbye|farewell|lonely|heartbreak|伤感|想念|寂寞|孤独|结束|再见/i.test(text)) return 'melancholy'
  // 歌词情感补充：统计忧伤词密度
  if (lyrics?.lines?.length) {
    const sadWords = /悲伤|忧伤|难过|泪|哭|痛|遗憾|错过|离开|孤独|寂寞|想念|思念| goodbye| sad| lonely| cry| miss| lose| pain/i
    let hits = 0
    for (const l of lyrics.lines) if (sadWords.test(l.text)) hits++
    if (hits >= 3) return 'melancholy'
  }
  // 歌词已确认就绪但没有任何歌词行 → 纯音乐（这是最可靠的信号：卡农等器乐曲无歌词）
  if (lyricsReady && (!lyrics || lyrics.lines.length === 0)) return 'ambient'
  return 'lively'
}

/** 音频分频与节拍分析（纯函数式状态机）。 */
class AudioBands {
  bass = 0; mid = 0; treble = 0; energy = 0
  private bassAvg = 0.15
  beat = 0            // 节拍脉冲 0..1，触发后快速衰减
  private beatCooldown = 0
  // 音节包络：追踪人声中频的瞬时起伏，驱动持续张合。
  private midAvg = 0.1
  syllable = 0        // 音节脉冲 0..1（上升沿触发，随后衰减）
  private sylCooldown = 0
  // 节奏速度：由节拍间隔估算（0=慢 1=快），用于匹配张嘴/闭嘴快慢。
  tempo = 0.5
  private lastBeatAt = 0
  private beatInterval = 0.5

  update(freq: Uint8Array, amp: number, dt: number, sens: number, time = 0): void {
    const n = freq.length
    let bass = 0, mid = 0, treble = 0
    if (n > 0) {
      const avg = (a: number, b: number) => {
        let s = 0, c = 0
        for (let i = a; i < b && i < n; i++) { s += freq[i]; c++ }
        return c ? s / c / 255 : 0
      }
      bass = avg(0, Math.max(1, Math.floor(n * 0.1)))
      mid = avg(Math.floor(n * 0.1), Math.floor(n * 0.4))
      treble = avg(Math.floor(n * 0.4), n)
    } else {
      // 无频谱授权时退化为按振幅近似
      bass = amp * 0.9; mid = amp * 0.6; treble = amp * 0.35
    }
    bass = clamp(bass * sens, 0, 1); mid = clamp(mid * sens, 0, 1); treble = clamp(treble * sens, 0, 1)
    this.bass = lerp(this.bass, bass, Math.min(1, dt * 12))
    this.mid = lerp(this.mid, mid, Math.min(1, dt * 10))
    this.treble = lerp(this.treble, treble, Math.min(1, dt * 8))
    this.energy = lerp(this.energy, clamp(amp * sens, 0, 1), Math.min(1, dt * 6))
    // 节拍：bass 超过滑动均值 ×1.25 且过了冷却
    this.bassAvg = lerp(this.bassAvg, bass, Math.min(1, dt * 1.5))
    this.beatCooldown = Math.max(0, this.beatCooldown - dt)
    if (bass > this.bassAvg * 1.25 && bass > 0.22 && this.beatCooldown <= 0) {
      this.beat = 1; this.beatCooldown = 0.22
      // 由相邻节拍间隔估算节奏：间隔 0.25s(240BPM)→快，0.9s(66BPM)→慢。
      if (this.lastBeatAt > 0) {
        const interval = clamp(time - this.lastBeatAt, 0.22, 1.0)
        this.beatInterval = lerp(this.beatInterval, interval, 0.35)
      }
      this.lastBeatAt = time
    }
    this.beat = Math.max(0, this.beat - dt * 3.5)
    // tempo：0（间隔≥0.85s 慢）→ 1（间隔≤0.35s 快）
    this.tempo = lerp(this.tempo, clamp((0.85 - this.beatInterval) / 0.5, 0, 1), Math.min(1, dt * 1.5))
    // 音节检测：中频（人声区）超过其滑动均值时触发一次张嘴脉冲。
    // 节奏越快，冷却越短、闭合越快 → 张合越急促；节奏越慢则相反。
    this.midAvg = lerp(this.midAvg, mid, Math.min(1, dt * 2.5))
    this.sylCooldown = Math.max(0, this.sylCooldown - dt)
    const cooldown = lerp(0.24, 0.09, this.tempo)       // 慢 0.24s / 快 0.09s
    const closeSpeed = lerp(3.0, 8.0, this.tempo)       // 慢闭得慢 / 快闭得快
    if (mid > this.midAvg * 1.12 && mid > 0.12 && this.sylCooldown <= 0) {
      this.syllable = 1; this.sylCooldown = cooldown
    }
    this.syllable = Math.max(0, this.syllable - dt * closeSpeed)
  }
}

/** 画质档位控制器：车机默认 full，仅实测帧率持续偏低才降档，回升后滞回恢复。 */
class QualityManager {
  quality: Quality = 'full'
  private fpsAvg = 60
  private lowFor = 0
  private highFor = 0
  private isCar: boolean
  private preferFull: boolean

  constructor(isCar: boolean, preferFull: boolean, reducedByOS: boolean) {
    this.isCar = isCar
    this.preferFull = preferFull
    // 车机是主打场景：即便宿主把车机判为 static，也一律以 full 起步，不降级。
    // 只有真实的系统级 reduced-motion / 低电量才作为非车机的降级依据。
    this.quality = (reducedByOS && !isCar) ? 'static' : 'full'
  }
  update(dt: number, osMotion: MotionMode): void {
    // 车机忽略宿主的 static/reduced 信号（宿主 detectMotion 把车机一刀切为 static），
    // 一律以实测帧率为准；非车机仍尊重系统偏好。
    if (!this.isCar && (osMotion === 'static' || osMotion === 'reduced')) {
      this.quality = osMotion === 'static' ? 'static' : 'reduced'
      return
    }
    // 车机/桌面都在性能允许时维持 full；只按实测帧率调节。
    if (dt <= 0) return
    const fps = 1 / dt
    this.fpsAvg = lerp(this.fpsAvg, fps, 0.05)
    const wantFull = this.preferFull || this.isCar
    if (wantFull && this.fpsAvg < 45) { this.lowFor += dt; this.highFor = 0 } else if (this.fpsAvg > 55) { this.highFor += dt; this.lowFor = 0 } else { this.lowFor = Math.max(0, this.lowFor - dt * 0.5); this.highFor = Math.max(0, this.highFor - dt * 0.5) }
    if (this.lowFor > 3 && this.quality === 'full') this.quality = 'reduced'
    else if (this.highFor > 10 && this.quality === 'reduced') this.quality = 'full'
  }
  get particleCount(): number { return this.quality === 'full' ? 64 : this.quality === 'reduced' ? 28 : 0 }
  get dprCap(): number { return this.quality === 'full' ? 2 : this.quality === 'reduced' ? 1.5 : 1 }
}

/** 前景粒子（音符 / 星光 / 落叶），按景深组分配大小/速度/透明度。 */
interface Particle { kind: 0 | 1 | 2; x: number; y: number; z: number; vy: number; vx: number; phase: number; size: number }
class ParticleField {
  items: Particle[] = []
  private seed = 1234567
  private rnd() { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; return this.seed / 4294967296 }
  resize(n: number): void {
    if (n === this.items.length) return
    this.items = []
    for (let i = 0; i < n; i++) {
      const kind = (i % 7 === 0 ? 0 : i % 3 === 0 ? 2 : 1) as 0 | 1 | 2
      this.items.push({ kind, x: this.rnd(), y: this.rnd(), z: 0.3 + this.rnd() * 0.7, vy: 0.02 + this.rnd() * 0.05, vx: (this.rnd() - 0.5) * 0.02, phase: this.rnd() * 6.28, size: 0.5 + this.rnd() * 0.8 })
    }
  }
  update(dt: number, bass: number, treble: number, intensity: number): void {
    const boost = 1 + bass * 1.5
    for (const p of this.items) {
      if (p.kind === 2) { // 落叶：从上往下飘
        p.y += p.vy * dt * 0.6 * boost
        p.x += (p.vx + Math.sin(p.phase + p.y * 8) * 0.015) * dt
        if (p.y > 1.1) { p.y = -0.1; p.x = this.rnd() }
      } else { // 音符/星光：上升
        p.y -= p.vy * dt * boost
        p.x += Math.sin(p.phase + p.y * 5) * 0.01 * dt
        if (p.y < -0.1) { p.y = 1.1; p.x = this.rnd() }
      }
    }
    void treble; void intensity
  }
}

/** 萤火虫粒子：带柔和光晕的光点，分层景深，随音乐节奏呼吸/飞舞。 */
interface Firefly {
  x: number; y: number        // 归一化坐标 0..1
  z: number                   // 景深 0.3..1
  vx: number; vy: number      // 漂移速度
  phase: number               // 闪烁相位
  size: number
  note: boolean               // 少量音符点缀
}
class FireflyField {
  items: Firefly[] = []
  private seed = 7654321
  private rnd() { this.seed = (this.seed * 1664525 + 1013904223) >>> 0; return this.seed / 4294967296 }
  resize(n: number): void {
    if (n === this.items.length) return
    this.items = []
    for (let i = 0; i < n; i++) {
      const note = i % 11 === 0 // 少量音符点缀（约 9%）
      this.items.push({
        x: this.rnd(), y: this.rnd(), z: 0.3 + this.rnd() * 0.7,
        vx: (this.rnd() - 0.5) * 0.012, vy: -0.006 - this.rnd() * 0.014,
        phase: this.rnd() * 6.28, size: 0.6 + this.rnd() * 1.1, note,
      })
    }
  }
  update(dt: number, bass: number, mid: number, beat: number): void {
    const speed = 1 + mid * 2.2
    for (const f of this.items) {
      f.x += (f.vx + Math.sin(f.phase + f.y * 7) * 0.008) * dt * speed
      f.y += f.vy * dt * speed
      if (f.y < -0.05) { f.y = 1.05; f.x = this.rnd() }
      if (f.x < -0.05) f.x = 1.05
      if (f.x > 1.05) f.x = -0.05
      f.phase += dt * (0.8 + bass * 2)
    }
    void beat
  }
}

/** three.js 运行时类型（assets/three.bundle.js 提供）。 */
interface ThreeLike {
  Scene: new () => SceneLike
  Color: new (c: string | number) => unknown
  PerspectiveCamera: new (fov: number, aspect: number, near: number, far: number) => CameraLike
  WebGLRenderer: new (o: Record<string, unknown>) => RendererLike
  AmbientLight: new (c: string | number, i: number) => LightLike
  DirectionalLight: new (c: string | number, i: number) => LightLike
  PointLight: new (c: string | number, i: number, d: number) => LightLike
  Group: new () => Object3DLike
  Mesh: new (g: unknown, m: unknown) => Object3DLike
  PlaneGeometry: new (w: number, h: number) => unknown
  ConeGeometry: new (r: number, h: number, seg: number, open: boolean) => unknown
  CylinderGeometry: new (rt: number, rb: number, h: number, seg: number, heightSeg?: number, openEnded?: boolean) => unknown
  CircleGeometry: new (r: number, seg: number) => unknown
  RingGeometry: new (ri: number, ro: number, seg: number) => unknown
  MeshStandardMaterial: new (o: Record<string, unknown>) => MaterialLike
  MeshBasicMaterial: new (o: Record<string, unknown>) => MaterialLike
  ShaderMaterial: new (o: Record<string, unknown>) => MaterialLike
  Vector3: new (x: number, y: number, z: number) => Vec3Like
  Box3: new () => { setFromObject(o: Object3DLike): Box3Like }
  GLTFLoader: new () => { load(url: string, ok: (g: { scene: Object3DLike }) => void, prog?: unknown, err?: (e: unknown) => void): void }
  DoubleSide: number
  AdditiveBlending: number
  ACESFilmicToneMapping: number
  SRGBColorSpace: string
}
interface Vec3Like { x: number; y: number; z: number; set(x: number, y: number, z: number): Vec3Like; copy(v: Vec3Like): Vec3Like; multiplyScalar(s: number): Vec3Like; applyMatrix4(m: unknown): Vec3Like }
interface Box3Like { min: Vec3Like; max: Vec3Like; getCenter(t: Vec3Like): Vec3Like; getSize(t: Vec3Like): Vec3Like }
interface Object3DLike {
  name: string; position: Vec3Like; rotation: { x: number; y: number; z: number }
  scale: Vec3Like & { setScalar(s: number): void }
  visible: boolean; frustumCulled: boolean; renderOrder: number
  material?: { side?: number; transparent?: boolean; opacity?: number; blending?: number; depthWrite?: boolean; color?: { set(c: string | number): void } }
  children: Object3DLike[]
  morphTargetInfluences?: number[]
  morphTargetDictionary?: Record<string, number>
  add(o: Object3DLike): void; traverse(cb: (o: Object3DLike) => void): void
}
interface SceneLike extends Object3DLike { background: unknown; fog: unknown }
interface CameraLike extends Object3DLike { aspect: number; fov: number; updateProjectionMatrix(): void; lookAt(x: number, y: number, z: number): void }
interface LightLike extends Object3DLike { position: Vec3Like; intensity: number; color: { set(c: string | number): void } }
interface RendererLike { domElement: HTMLCanvasElement; toneMapping: number; outputColorSpace: string; setSize(w: number, h: number): void; setPixelRatio(r: number): void; render(s: SceneLike, c: CameraLike): void; dispose(): void }
interface MaterialLike { uniforms: Record<string, { value: unknown }>; dispose(): void }

export const create: PluginFactory = (ctx) => new SquirrelController(ctx)

let threePromise: Promise<ThreeLike> | null = null
function loadThree(base: string): Promise<ThreeLike> {
  if (!threePromise) threePromise = import(/* @vite-ignore */ base + 'assets/three.bundle.js?v=3.4.0') as unknown as Promise<ThreeLike>
  return threePromise
}

class SquirrelController implements PluginController {
  private ctx: PluginContext
  private base = ''
  private wrap: HTMLDivElement | null = null
  private canvasWrap: HTMLDivElement | null = null
  private stage: HTMLCanvasElement | null = null
  private info: HTMLDivElement | null = null
  private lyricPanel: HTMLDivElement | null = null
  private lyricLines: HTMLDivElement | null = null
  private stopRaf: (() => void) | null = null
  private offVis: (() => void) | null = null

  private t = 0
  private mouth = 0
  private blink = 0
  private blinkTimer = 2
  private ear = 0
  private earTimer = 4
  private lastContent = ''
  private w = 0; private h = 0
  private visible = true
  private ready = false
  private failed = false
  private lyricIndex = -1
  private lyricKey = ''
  private view: 'play' | 'lyrics' = 'play'

  private three: ThreeLike | null = null
  private renderer: RendererLike | null = null
  private scene: SceneLike | null = null
  private camera: CameraLike | null = null
  private model: Object3DLike | null = null
  private modelRoot: Object3DLike | null = null
  private tailMesh: Object3DLike | null = null
  private contactShadow: Object3DLike | null = null
  private bgMat: MaterialLike | null = null
  private keyLight: LightLike | null = null
  private rimLight: LightLike | null = null
  private spotLight: LightLike | null = null
  private beamMat: MaterialLike | null = null
  private modelScale = 1
  private disposed = false

  private morphs: { mesh: Object3DLike; index: number; name: string; kind: 'mouth' | 'mouthSoft' | 'brow' | 'blink' | 'ear' }[] = []
  private bands = new AudioBands()
  private quality: QualityManager | null = null
  private particles = new ParticleField()
  private fireflies = new FireflyField()
  private ambientBlend = 0          // 萤火虫模式淡入权重（0=lively/melancholy, 1=ambient）
  private leadFirefly = false       // 主角动物 = 萤火虫（松鼠不出现，始终萤火虫之夜）
  private wasAmbient = false        // 当前是否处于萤火虫状态
  private prevAmbient = false       // 切歌瞬间：上一首是否处于萤火虫状态
  private trackChanged = false      // 本帧是否刚发生切歌（决定是否按连续纯音乐处理）
  private ambientHold = false       // 本首是否沿用上一首的萤火虫状态（连续纯音乐，不做转场）
  private lastFreq: { length: number; [i: number]: number } = new Uint8Array(0)

  // 布局/配色状态机（连续插值，避免跳变）
  private lyricsWeight = 0
  private barWeight = 1
  private barTarget = 1
  private paletteT = 0
  private lastContainerH = 0
  /** 当前情绪模式与平滑强度（0=lively, 1=ambient/melancholy 满强度） */
  private mood: Mood = 'lively'
  private moodBlend = 0
  private sadBlend = 0
  private moodCheckAt = 0

  constructor(ctx: PluginContext) { this.ctx = ctx }

  mount(container: HTMLElement, ctx: PluginContext): void {
    this.ctx = ctx
    this.view = ctx.getState().view
    try { this.base = new URL('.', import.meta.url).href } catch { this.base = '/plugins/official.forest-concert/' }
    const wrap = document.createElement('div')
    wrap.className = 'srp-squirrel'; wrap.dataset.view = this.view
    const main = document.createElement('div'); main.className = 'srp-main'
    const canvasWrap = document.createElement('div'); canvasWrap.className = 'srp-canvas-wrap'
    const stage = document.createElement('canvas'); stage.className = 'srp-stage-fx'
    stage.setAttribute('role', 'img'); stage.setAttribute('aria-label', '森林音乐会 · 音乐可视化舞台')
    canvasWrap.append(stage)
    const info = document.createElement('div'); info.className = 'srp-squirrel-info'
    main.append(canvasWrap, info)
    const lyricPanel = document.createElement('div'); lyricPanel.className = 'srp-lyrics-panel'
    const lyricTitle = document.createElement('div'); lyricTitle.className = 'srp-lyrics-head'; lyricTitle.textContent = '♪ 同步歌词'
    const lyricLines = document.createElement('div'); lyricLines.className = 'srp-lyrics-lines'
    lyricPanel.append(lyricTitle, lyricLines)
    wrap.append(main, lyricPanel); container.append(wrap)
    this.wrap = wrap; this.canvasWrap = canvasWrap; this.stage = stage; this.info = info
    this.lyricPanel = lyricPanel; this.lyricLines = lyricLines

    // 车机检测：UA（NIO/蔚来/ES8 等）+ 宽横屏特征，与宿主 mediaEnv 判定一致或更宽松。
    // 车机一律以 full 起步，不跟宿主一刀切的 static 降级。
    const isCar = (() => {
      try {
        const ua = navigator.userAgent || ''
        if (/Automotive|AndroidAuto|CarPlay|carplay|NIO|蔚来|ES8|ES6|ET7|ET5/i.test(ua)) return true
        const coarse = matchMedia('(pointer: coarse)').matches
        const noHover = !matchMedia('(hover: hover)').matches
        return window.innerWidth >= 800 && window.innerHeight >= 380 && window.innerWidth / window.innerHeight >= 1.6 && coarse && noHover
      } catch { return false }
    })()
    const cfg = ctx.config()
    this.quality = new QualityManager(isCar, cfg.carHQ !== false, ctx.motion() === 'static')
    wrap.dataset.car = isCar ? '1' : '0'

    this.applyView()
    this.lastContainerH = container.clientHeight || 600
    this.resize(container.clientWidth || 800, container.clientHeight || 600, ctx)
    this.stopRaf = ctx.raf((t) => this.frame(t))
    this.offVis = ctx.on('visibilitychange', (v) => { this.visible = v !== false })
    this.renderInfo(); this.renderLyrics()
    this.detectMood() // 初始情绪判定
    void this.initWebGL()
  }

  private applyView(): void {
    if (!this.wrap) return
    this.wrap.dataset.view = this.view
    if (this.info) (this.info as HTMLElement).style.display = (this.ctx.config().showInfo === false) ? 'none' : ''
    const host = this.canvasWrap?.parentElement?.parentElement
    if (host && this.ready) this.resize(host.clientWidth, host.clientHeight, this.ctx)
  }

  update(ctx: PluginContext, changed: ReadonlySet<keyof ReturnType<PluginContext['getState']> | 'config'>): void {
    if (changed.has('view')) { this.view = ctx.getState().view; this.applyView() }
    if (changed.has('config')) {
      this.applyView()
      if (this.quality) this.quality = new QualityManager(this.wrap?.dataset.car === '1', ctx.config().carHQ !== false, ctx.motion() === 'static')
      this.applyTheme()
    }
    if (changed.has('contentKey')) {
      // 切歌瞬间记录：上一首是否已处于萤火虫状态（供连续纯音乐判断，避免重复转场）。
      // 只在切歌时更新，兜底轮询不覆盖。
      this.prevAmbient = this.ambientBlend > 0.5
      this.trackChanged = true
      this.lastContent = ctx.getState().contentKey; this.t = 0; this.lyricIndex = -1; this.lyricKey = ''
    }
    if (changed.has('config') || changed.has('title') || changed.has('artist') || changed.has('contentKey')) this.renderInfo()
    if (changed.has('lyricsReady') || changed.has('contentKey') || changed.has('positionSec') || changed.has('view')) this.renderLyrics()
    // 情绪检测：切歌 / 歌手歌名变化 / 歌词就绪 / 配置变化时重新判定。
    if (changed.has('contentKey') || changed.has('title') || changed.has('artist') || changed.has('lyricsReady') || changed.has('config')) this.detectMood()
  }

  /** 判定歌曲情绪并同步到 wrapper / shader。
   *  主角动物（萤火虫）独立于情绪：萤火虫主角时始终是萤火虫之夜，
   *  与歌曲类型无关；情绪识别开关/各模式开关可分别关闭。
   *  连续纯音乐时保持萤火虫状态、不重复做淡入淡出转场（无跳变）。 */
  private detectMood(): void {
    const s = this.ctx.getState()
    const cfg = this.ctx.config()
    let m = cfg.moodDetect === false ? 'lively' : detectMood(s.title, s.artist, this.ctx.lyrics(), s.lyricsReady)
    if (m === 'ambient' && cfg.ambientMode === false) m = 'lively' // 关闭纯音乐模式
    if (m === 'melancholy' && cfg.melancholyMode === false) m = 'lively' // 关闭忧伤模式
    // 兼容旧英文枚举值（firefly / squirrel），后续统一用中文值。
    this.leadFirefly = cfg.leadAnimal === '萤火虫' || cfg.leadAnimal === 'firefly'
    // 连续纯音乐：刚切歌且上一首已是萤火虫状态 → 本首直接保持，不做转场（无跳变）。
    if (this.trackChanged) {
      this.ambientHold = (m === 'ambient' && this.prevAmbient)
      this.trackChanged = false
    }
    if (m !== this.mood) {
      this.mood = m
      this.ctx.log('warn', `歌曲情绪：${m}（${s.title}）`)
    }
    if (this.wrap) this.wrap.dataset.mood = m
  }

  onEvent(event: string): void {
    if (event === 'trackchange') { this.t = 0; this.lyricIndex = -1; this.lyricKey = '' }
  }

  private applyTheme(): void {
    if (!this.wrap) return
    const showSpec = this.ctx.config().spectrum !== false
    const density = clamp(Number(this.ctx.config().particles ?? 1), 0, 2)
    this.wrap.dataset.spectrum = showSpec ? '1' : '0'
    this.wrap.style.setProperty('--sq-density', String(density))
  }

  resize(_width: number, _height: number, _ctx: PluginContext): void {
    if (!this.ready || !this.renderer || !this.camera || !this.canvasWrap) return
    const w = Math.max(1, this.canvasWrap.clientWidth || 800)
    const h = Math.max(1, this.canvasWrap.clientHeight || 600)
    if (w === this.w && h === this.h) return
    // 容器高度变大 → 底部栏隐藏（影院态），barWeight 平滑到 0；缩小 → 到 1。
    if (this.lastContainerH > 0 && h > this.lastContainerH * 1.08) this.barTarget = 0
    else if (h < this.lastContainerH * 0.92) this.barTarget = 1
    this.lastContainerH = h
    this.w = w; this.h = h
    this.renderer.setSize(w, h)
    const dpr = Math.min(this.quality?.dprCap ?? 2, window.devicePixelRatio || 1)
    this.renderer.setPixelRatio(dpr)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    if (this.stage) { this.stage.width = Math.floor(w * dpr); this.stage.height = Math.floor(h * dpr) }
    // 模型缩放统一在 frame() 里按 fit 计算（脚固定 y=0），此处不再重复设置。
    // 镜头距离由 frame() 按情绪模式平滑控制（此处不再硬设，避免切换跳变）。
  }

  destroy(): void {
    this.disposed = true
    this.stopRaf?.(); this.stopRaf = null
    this.offVis?.(); this.offVis = null
    this.bgMat?.dispose(); this.beamMat?.dispose()
    this.model?.traverse((o) => { if (o.material) { o.material.transparent = false; o.material = undefined } })
    this.renderer?.dispose()
    this.wrap?.remove()
    this.canvasWrap = null; this.stage = null; this.info = null; this.wrap = null
    this.lyricPanel = null; this.lyricLines = null
    this.three = null; this.renderer = null; this.scene = null; this.camera = null; this.model = null
  }

  // ---------- WebGL 初始化 ----------
  private async initWebGL(): Promise<void> {
    try {
      const three = await loadThree(this.base)
      if (this.disposed || !this.canvasWrap) return
      this.three = three
      const renderer = new three.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
      renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1))
      renderer.toneMapping = three.ACESFilmicToneMapping
      renderer.outputColorSpace = three.SRGBColorSpace
      renderer.domElement.className = 'srp-webgl-canvas'
      this.canvasWrap.prepend(renderer.domElement)
      this.renderer = renderer

      const scene = new three.Scene(); scene.background = null
      const camera = new three.PerspectiveCamera(35, 1, 0.1, 100)
      camera.position.set(0, 0.42, 3.6); camera.lookAt(0, 0.38, 0)
      this.scene = scene; this.camera = camera
      this.applyTheme()

      // 四层背景：夜色渐变 + 呼吸光晕 + 流动光带 + 散景 + 暗角（GLSL 内配色插值）。
      const bgMat = new three.ShaderMaterial({
        transparent: true, depthWrite: false,
        uniforms: { uTime: { value: 0 }, uBass: { value: 0 }, uMid: { value: 0 }, uTreble: { value: 0 }, uBeat: { value: 0 }, uPalette: { value: 0 }, uTint: { value: 0 }, uMood: { value: 0 }, uSad: { value: 0 }, uAmbient: { value: 0 } },
        vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.999, 1.0); }`,
        fragmentShader: `
          precision mediump float; varying vec2 vUv;
          uniform float uTime, uBass, uMid, uTreble, uBeat, uPalette, uTint, uMood, uSad, uAmbient;
          float hash(vec2 p){ return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
          void main(){
            vec2 p = vUv - 0.5; p.y += 0.12;
            float d = length(p * vec2(1.0, 1.2));
            // 主题色：森林暖橙/夜蓝 -> 星空紫蓝
            vec3 nightA = mix(vec3(0.10,0.07,0.13), vec3(0.05,0.07,0.18), uPalette);
            vec3 nightB = mix(vec3(0.22,0.11,0.10), vec3(0.16,0.10,0.28), uPalette);
            vec3 warm = mix(vec3(1.0,0.62,0.30), vec3(0.62,0.55,1.0), uPalette);
            vec3 accent = mix(vec3(1.0,0.52,0.45), vec3(0.45,0.82,1.0), uPalette);
            // 呼吸光晕
            float glow = smoothstep(0.78, 0.05, d) * (0.30 + uBass*0.4 + uBeat*0.15);
            // 流动光带（极光）
            float band = sin(p.x*6.0 + uTime*0.25 + sin(p.y*5.0))*0.5+0.5;
            band *= smoothstep(0.8,0.1,d) * (0.05 + uMid*0.10);
            // 散景光斑
            float bokeh = 0.0;
            for(int i=0;i<6;i++){
              float fi=float(i);
              vec2 c=vec2(hash(vec2(fi,1.0)), hash(vec2(fi,2.0)));
              c.y = fract(c.y + uTime*(0.006+0.004*fi));
              float r=0.02+0.03*hash(vec2(fi,3.0));
              float bd=length((p-c)*vec2(1.0,1.2));
              bokeh += smoothstep(r, r*0.3, bd) * (0.04+0.05*uTreble);
            }
            // 情绪调色：忧伤偏冷蓝紫、亮度低；纯音乐氛围偏柔和。
            vec3 sadA = vec3(0.05,0.07,0.14);
            vec3 sadB = vec3(0.12,0.10,0.22);
            vec3 moodA = mix(nightA, sadA, uSad);
            vec3 moodB = mix(nightB, sadB, uSad);
            // 纯音乐：缓慢的色调/亮度流动（以旋律能量调制），把注意力给氛围。
            float slow = sin(uTime*0.18)*0.5+0.5;
            float slow2 = sin(uTime*0.11+1.7)*0.5+0.5;
            vec3 drift = mix(vec3(0.10,0.06,0.03), vec3(0.04,0.09,0.14), slow2);
            moodA += drift * uMood * (0.35 + slow*0.3);
            moodB += drift * uMood * (0.25 + slow2*0.25);
            // 暗角
            float vig = 1.0 - smoothstep(0.35, 0.85, d)*0.55;
            vec3 col = mix(moodA, moodB, clamp(vUv.y,0.0,1.0));
            // 2D 聚光锥（顶部中央向下扩散，柔和无硬边）
            float ty = 1.0 - vUv.y;
            float halfW = 0.06 + ty * 0.42;
            float dx = abs(vUv.x - 0.5);
            float cone = 1.0 - smoothstep(halfW * 0.45, halfW, dx);
            cone *= smoothstep(0.02, 0.18, ty) * (1.0 - smoothstep(0.68, 0.92, ty));
            float fg = length((vUv - vec2(0.5, 0.16)) * vec2(1.0, 3.2));
            float floorGlow = pow(max(0.0, 1.0 - fg), 3.0) * 0.6;
            // 情绪弱化聚光与闪光：纯音乐/忧伤时收敛灯光，让角色退为点缀。
            float moodDim = 1.0 - uMood * 0.55;
            col += warm * (cone * (0.10 + uBass * 0.14) + glow * 0.42 + floorGlow * (0.12 + uBass * 0.14)) * moodDim;
            col += accent * (band + bokeh) * moodDim + warm * uBeat * 0.05 * moodDim;
            // 忧伤时叠加一层柔和冷雾，整体压暗
            col = mix(col, col * vec3(0.72,0.78,1.0), uSad * 0.5);
            // 萤火虫之夜：深邃夜色 + 极缓慢流动的柔光带（与旋律长期能量同步）。
            vec3 deep = mix(vec3(0.015,0.025,0.05), vec3(0.03,0.02,0.06), slow);
            float aurora = sin(p.x*3.0 + uTime*0.12 + sin(p.y*2.5))*0.5+0.5;
            aurora *= smoothstep(0.9,0.1,d);
            vec3 nightGlow = deep + mix(vec3(0.04,0.09,0.10), vec3(0.09,0.05,0.12), slow2) * aurora * (0.5 + uMid*0.4);
            col = mix(col, nightGlow, uAmbient);
            col *= vig;
            col = mix(col, col*vec3(1.05,0.98,0.92), uTint);
            // 边缘羽化：向四周渐隐为透明，让宿主背景自然透出，消除硬矩形边界。
            vec2 e = abs(vUv - 0.5) * 2.0;
            float edge = min(1.0 - smoothstep(0.55, 1.0, e.x), 1.0 - smoothstep(0.5, 1.0, e.y));
            float radial = 1.0 - smoothstep(0.35, 0.95, d);
            float alpha = edge * mix(0.55, 1.0, radial);
            gl_FragColor = vec4(col, alpha);
          }`,
      })
      const bg = new three.Mesh(new three.PlaneGeometry(2, 2), bgMat)
      bg.frustumCulled = false; bg.renderOrder = -1
      this.bgMat = bgMat; scene.add(bg as unknown as Object3DLike)

      scene.add(new three.AmbientLight(0xffffff, 1.15))
      const key = new three.DirectionalLight(0xfff1dd, 2.0); key.position.set(2.2, 3.2, 3.5); scene.add(key)
      const rim = new three.DirectionalLight(0x7a8cff, 1.2); rim.position.set(-2.5, 1.2, -1.8); scene.add(rim)
      const spot = new three.PointLight(0xffd9a0, 1.8, 10); spot.position.set(0, 1.8, 2.2); scene.add(spot)
      this.keyLight = key; this.rimLight = rim; this.spotLight = spot

      // 体积光锥（半透明 additive 圆锥，simulate 聚光灯），底部圆舞台光晕。
      const beamMat = new three.ShaderMaterial({
        transparent: true, depthWrite: false, blending: three.AdditiveBlending, side: three.DoubleSide,
        uniforms: { uTime: { value: 0 }, uBass: { value: 0 } },
        vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
        fragmentShader: `precision mediump float; varying vec2 vUv; uniform float uTime,uBass;
          void main(){
            // 垂直方向羽化：底部（开口，vUv.y 小）长距离淡出到地面，顶部（尖端）也淡出
            float fade = smoothstep(0.25, 0.7, vUv.y) * (1.0 - smoothstep(0.62, 0.85, vUv.y));
            float a = fade * (0.028 + uBass * 0.05);
            gl_FragColor = vec4(1.0, 0.85, 0.6, a);
          }`,
      })
      void beamMat; // 光锥改由背景 shader 以 2D 方式绘制，避免几何硬边

      const loader = new three.GLTFLoader()
      const modelUrl = this.base + 'assets/squirrel-singer.glb?v=3.4.0'
      // CSP 兼容：遮蔽 createImageBitmap → TextureLoader（img-src blob: 允许）。
      const g = globalThis as unknown as { createImageBitmap?: unknown }
      const origCIB = g.createImageBitmap
      const restoreCIB = () => { if (origCIB !== undefined) g.createImageBitmap = origCIB }
      g.createImageBitmap = undefined
      loader.load(modelUrl, (gltf) => {
        restoreCIB()
        if (this.disposed) return
        const model = gltf.scene
        model.traverse((o) => { if (o.material) o.material.side = three.DoubleSide })
        this.morphs = this.findMorphs(model)
        // 识别独立网格：尾巴。网格名通用，按包围盒位置兜底——位于主体侧后方（z 最小）的大网格。
        const back: { mesh: Object3DLike | null; z: number } = { mesh: null, z: Infinity }
        model.traverse((o) => {
          const n = o.name.toLowerCase()
          if (/tail|尾巴/.test(n)) { this.tailMesh = o; return }
          if (o.children.length === 0 && o.position && o.position.z < back.z) { back.z = o.position.z; back.mesh = o }
        })
        if (!this.tailMesh && back.mesh && back.z < -0.2 && Math.abs(back.mesh.position.x) > 0.1) this.tailMesh = back.mesh
        const box = new three.Box3().setFromObject(model)
        const size = box.getSize(new three.Vector3(0, 0, 0))
        this.modelScale = 1.05 / Math.max(size.x, size.y, size.z)
        model.scale.setScalar(this.modelScale)
        // 以"脚"为定位基准：扫描最低处的顶点求脚部中心，而不是包围盒中心
        // （尾巴会把包围盒中心拉向后方，导致松鼠站不到年轮中央）。
        const foot = this.findFootCenter(model, box.min.y)
        // 脚底对齐 y=0，脚中心对齐舞台中心 (0,0)：松鼠稳稳站在年轮中央。
        model.position.set(-foot.x * this.modelScale, -box.min.y * this.modelScale, -foot.z * this.modelScale)
        const root = new three.Group(); root.add(model); scene.add(root)
        this.model = model; this.modelRoot = root

        // 树桩舞台（契合"森林星光"主题）：年轮顶面 + 树皮侧面 + 苔藓边缘，程序化生成。
        // 不再是薄圆盘/飞碟，而是有年轮、有厚度的自然树桩，松鼠站在年轮中央。
        const stageR = 0.44
        const stumpH = 0.16
        // 树皮侧面（垂直纹理，上亮下暗）
        const bark = new three.Mesh(
          new three.CylinderGeometry(stageR, stageR * 1.04, stumpH, 48, 1, true),
          new three.ShaderMaterial({
            side: three.DoubleSide, transparent: true,
            uniforms: {},
            vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
            fragmentShader: `precision mediump float; varying vec2 vUv;
              void main(){
                float grain = sin(vUv.x*90.0 + sin(vUv.y*14.0)*2.5)*0.5+0.5;
                float crack = smoothstep(0.82,1.0, sin(vUv.x*28.0)*0.5+0.5);
                vec3 c = mix(vec3(0.20,0.12,0.07), vec3(0.34,0.21,0.12), grain);
                c *= 1.0 - crack*0.35;
                c *= 0.55 + vUv.y*0.45;
                gl_FragColor = vec4(c, 1.0);
              }`,
          }),
        )
        bark.position.set(0, -stumpH / 2 - 0.004, 0)
        scene.add(bark as unknown as Object3DLike)
        // 年轮顶面（同心环 + 心材 + 苔藓边缘）
        const top = new three.Mesh(
          new three.CircleGeometry(stageR, 64),
          new three.ShaderMaterial({
            side: three.DoubleSide, transparent: true, depthWrite: false,
            uniforms: {},
            vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
            fragmentShader: `precision mediump float; varying vec2 vUv;
              void main(){
                vec2 p = vUv - 0.5;
                float r = length(p) * 2.0;
                float ang = atan(p.y, p.x);
                float wobble = sin(ang*3.0)*0.012 + sin(ang*7.0)*0.006;
                float rr = r + wobble;
                float rings = sin(rr*26.0)*0.5+0.5;
                rings = smoothstep(0.42,0.72,rings);
                vec3 wood = mix(vec3(0.38,0.24,0.14), vec3(0.48,0.31,0.19), rings);
                wood *= 1.0 - smoothstep(0.0,0.32,r)*0.12; // 心材略深
                // 苔藓边缘：不规则绿色镶边
                float mossEdge = smoothstep(0.80,0.99, r + sin(ang*11.0)*0.035 + sin(ang*5.0)*0.02);
                vec3 moss = vec3(0.20,0.30,0.13);
                wood = mix(wood, moss, mossEdge*0.55);
                float a = 1.0 - smoothstep(0.96,1.0,r);
                gl_FragColor = vec4(wood, a);
              }`,
          }),
        )
        top.position.set(0, -0.004, 0); top.rotation.x = -Math.PI / 2
        scene.add(top as unknown as Object3DLike)
        // 树桩向下的土丘渐隐：自然落地，无高脚飞碟感。
        const base = new three.Mesh(
          new three.CylinderGeometry(stageR * 1.0, stageR * 1.15, 0.34, 48, 1, true),
          new three.ShaderMaterial({
            transparent: true, depthWrite: false, side: three.DoubleSide,
            uniforms: {},
            vertexShader: `varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
            fragmentShader: `precision mediump float; varying vec2 vUv;
              void main(){ float a=vUv.y*vUv.y*0.22; gl_FragColor=vec4(0.12,0.08,0.06,a); }`,
          }),
        )
        base.position.set(0, -stumpH - 0.15, 0)
        scene.add(base as unknown as Object3DLike)
        // 接触阴影：脚下深色椭圆，牢牢"钉"住松鼠。
        const shadow = new three.Mesh(
          new three.CircleGeometry(0.24, 32),
          new three.MeshBasicMaterial({ color: 0x0a0604, transparent: true, opacity: 0.4, side: three.DoubleSide, depthWrite: false }),
        )
        shadow.position.set(0, -0.001, 0); shadow.rotation.x = -Math.PI / 2
        scene.add(shadow as unknown as Object3DLike)
        this.contactShadow = shadow

        this.ready = true
        this.applyTheme(); this.resize(0, 0, this.ctx)
      }, undefined, (err) => {
        restoreCIB()
        this.ctx.log('error', 'GLB 模型加载失败：' + String(err)); this.failed = true; this.showFallback()
      })
    } catch (err) {
      this.ctx.log('error', 'WebGL 初始化失败：' + String(err)); this.failed = true; this.showFallback()
    }
  }

  /**
   * 求脚部中心：遍历所有网格顶点，取世界 y 最低处附近（阈值 0.15*模型高度）的顶点，
   * 求其 x/z 均值。比包围盒中心更能代表"站立点"，避免尾巴把中心拉偏。
   */
  private findFootCenter(model: Object3DLike, minY: number): { x: number; z: number } {
    const three = this.three
    if (!three) return { x: 0, z: 0 }
    const v = new three.Vector3(0, 0, 0)
    const threshold = minY + 0.15
    let sx = 0, sz = 0, n = 0
    model.traverse((o) => {
      // 用局部矩阵把顶点变换到模型根坐标系
      const geo = (o as unknown as { geometry?: { attributes?: { position?: { count: number; getX(i: number): number; getY(i: number): number; getZ(i: number): number } } } }).geometry
      const pos = geo?.attributes?.position
      if (!pos) return
      const matrix = (o as unknown as { matrixWorld: unknown }).matrixWorld
      for (let i = 0; i < pos.count; i++) {
        v.set(pos.getX(i), pos.getY(i), pos.getZ(i))
        // 顶点变换到世界（模型根）坐标
        if (matrix) v.applyMatrix4(matrix as never)
        if (v.y <= threshold) { sx += v.x; sz += v.z; n++ }
      }
    })
    return n ? { x: sx / n, z: sz / n } : { x: 0, z: 0 }
  }

  private findMorphs(model: Object3DLike): { mesh: Object3DLike; index: number; name: string; kind: 'mouth' | 'mouthSoft' | 'brow' | 'blink' | 'ear' }[] {
    // 兼容 mouth_open / mouthopen / mouh_open（Blender 导出时可能少字母）
    const MOUTH = /mouth_open|mouthopen|mouh_open|mouhopen|^open$|张嘴|开口/i
    const MOUTH_SOFT = /mouthsingsoft|mouthsoft|微张|轻唱|singsoft/i
    const BROW = /brow|眉/i
    const BLINK = /blink|眨眼|眯眼|eye.?close|wink/i
    const EAR = /ear|shake|耳朵|抖耳/i
    const CLOSE = /close|closed|闭嘴|闭合|shut/i
    const found: { mesh: Object3DLike; index: number; name: string; kind: 'mouth' | 'mouthSoft' | 'brow' | 'blink' | 'ear'; score: number }[] = []
    model.traverse((o) => {
      const dict = o.morphTargetDictionary; const inf = o.morphTargetInfluences
      if (!dict || !inf || !inf.length) return
      for (const [name, index] of Object.entries(dict)) {
        let kind: 'mouth' | 'mouthSoft' | 'brow' | 'blink' | 'ear' = 'mouth'; let score = 1
        if (BROW.test(name)) { kind = 'brow'; score = 5 }
        else if (MOUTH_SOFT.test(name)) { kind = 'mouthSoft'; score = 5 }
        else if (EAR.test(name)) { kind = 'ear'; score = 4 }
        else if (BLINK.test(name)) { kind = 'blink'; score = 3 }
        else if (MOUTH.test(name)) { kind = 'mouth'; score = 2 }
        if (CLOSE.test(name)) score -= 1
        found.push({ mesh: o, index, name, kind, score })
      }
    })
    if (!found.length) return []
    const mouths = found.filter((f) => f.kind === 'mouth' || f.kind === 'mouthSoft')
    const blinks = found.filter((f) => f.kind === 'blink')
    const ears = found.filter((f) => f.kind === 'ear')
    const brows = found.filter((f) => f.kind === 'brow')
    const chosen = [...mouths, ...blinks, ...ears, ...brows]
    this.ctx.log('warn', `发现形态键：${chosen.map((f) => `${f.name}(${f.kind})`).join(', ')} — 已启用嘴部/眉毛/眨眼/耳朵动画`)
    return chosen.map(({ mesh, index, name, kind }) => ({ mesh, index, name, kind }))
  }

  private showFallback(): void {
    if (!this.canvasWrap || this.canvasWrap.querySelector('.srp-fallback')) return
    const el = document.createElement('div'); el.className = 'srp-fallback'
    el.textContent = '当前环境不支持 WebGL，无法显示 3D 松鼠'
    this.canvasWrap.append(el)
  }

  // ---------- 动画主循环 ----------
  private frame(time: number): void {
    if (!this.ready || !this.renderer || !this.scene || !this.camera || !this.visible) return
    const dt = Math.min(0.05, (time - (this._last || time)) / 1000)
    this._last = time
    this.quality?.update(dt, this.ctx.motion())
    const q = this.quality?.quality ?? 'full'
    if (q === 'static' && this.t > 0 && Math.floor(time / 1000) % 2 !== 0) return
    const s = this.ctx.getState()
    // 兜底：每 1.5 秒重判一次情绪（歌词异步缓存完成或配置变更时不错过）。
    if (time - this.moodCheckAt > 1500) { this.moodCheckAt = time; this.detectMood() }
    const cfg = this.ctx.config()
    const sens = clamp(Number(cfg.sensitivity) || 1, 0.2, 3)
    const inIntro = s.playing && s.lyricsReady && s.firstLyricMs > 0 && (s.positionSec * 1000) < s.firstLyricMs - 350
    const singing = s.playing && !inIntro
    const raw = singing && q !== 'static' ? this.ctx.amplitude() * sens : 0
    const freq = singing ? this.ctx.frequencies() : new Uint8Array(0)
    if (freq && freq.length) this.lastFreq = freq
    this.bands.update(freq, raw, dt, 1, time)
    const B = this.bands

    // 唱段嘴巴持续张合：以人声中频的音节脉冲为主，叠加轻微时间振荡兜底。
    // 音节脉冲（B.syllable）在每个音节上升沿触发，让嘴跟着词句开合；
    // 能量决定张嘴的基础幅度（唱得响张得大），安静时自然收小。
    let mouthTarget = 0
    if (singing) {
      const base = clamp(B.energy * 2.0, 0.12, 0.95)   // 基础开度随音量（加大）
      const syllable = B.syllable                       // 音节脉冲 0..1
      const oscFreq = lerp(6, 15, B.tempo) * (s.rate || 1) // 节奏越快，兜底振荡越快
      const osc = 0.5 + 0.5 * Math.sin(this.t * oscFreq)
      // 张合幅度加大：闭得更小、张得更大（加大音节与振荡的权重，压低基线）。
      mouthTarget = clamp(base * (0.15 + syllable * 0.95 + osc * 0.35), 0, 1)
    }
    this.mouth = easeApproach(this.mouth, mouthTarget, dt, 22)
    // 眨眼 + 耳朵抖动（earShake）：定时触发，强拍时也会抖动，快速回弹。
    if (q !== 'static') {
      this.blinkTimer -= dt
      if (this.blinkTimer <= 0) { this.blink = 1; this.blinkTimer = 2.6 + Math.random() * 2.5 }
      this.blink = easeApproach(this.blink, 0, dt, 12)
      this.earTimer -= dt
      if (this.earTimer <= 0 || (singing && B.beat > 0.85 && Math.random() < 0.04)) {
        this.ear = 1; this.earTimer = 3.5 + Math.random() * 3
      }
      this.ear = easeApproach(this.ear, 0, dt, 9)
    }
    const speed = q === 'static' ? 0 : s.rate || 1
    this.t += dt * speed

    // 状态机插值：布局与配色
    this.lyricsWeight = easeApproach(this.lyricsWeight, this.view === 'lyrics' && s.lyricsReady ? 1 : 0, dt, 4)
    this.barWeight = easeApproach(this.barWeight, this.barTarget, dt, 4) // 由 resize 设定目标
    // 情绪强度：ambient 满强度、melancholy 略弱、lively 为 0；平滑过渡避免切歌跳变。
    const moodTarget = this.mood === 'lively' ? 0 : this.mood === 'ambient' ? 1 : 0.85
    this.moodBlend = easeApproach(this.moodBlend, moodTarget, dt, 1.2)
    const sadTarget = this.mood === 'melancholy' ? 1 : 0
    this.sadBlend = easeApproach(this.sadBlend, sadTarget, dt, 1.2)
    // 萤火虫模式：主角动物=萤火虫时恒为 1（与歌曲类型无关）；
    // 纯音乐（ambient）时也进入。缓慢淡入淡出做转场。
    const ambientTarget = (this.leadFirefly || this.mood === 'ambient') ? 1 : 0
    if (this.ambientHold && ambientTarget === 1) {
      // 连续纯音乐：已在萤火虫状态则直接保持，不做淡入淡出（无跳变）。
      this.ambientBlend = 1
    } else {
      this.ambientBlend = easeApproach(this.ambientBlend, ambientTarget, dt, 0.9)
    }
    this.wasAmbient = this.ambientBlend > 0.5
    // 场景固定为 forest 森林暖色系（主题已不作为配置项）
    this.paletteT = 0
    if (this.wrap) {
      this.wrap.style.setProperty('--sq-lyrics', String(this.lyricsWeight))
      this.wrap.style.setProperty('--sq-bar', String(this.barWeight))
      this.wrap.style.setProperty('--sq-energy', String(B.energy))
      this.wrap.dataset.ambient = this.ambientBlend > 0.5 ? '1' : '0'
      // 同步到宿主 .fls 根节点，供 CSS 调整舞台外的全屏氛围底（不依赖 :has 兼容性）。
      const fls = this.wrap.closest('.fls') as HTMLElement | null
      if (fls) fls.dataset.sqAmbient = this.ambientBlend > 0.5 ? '1' : '0'
    }
    // 萤火虫是主角时：松鼠与舞台直接隐藏（不做淡出），萤火虫铺满全屏。
    if (this.renderer) {
      const op = this.leadFirefly ? 0 : 1 - this.ambientBlend
      this.renderer.domElement.style.opacity = String(op < 0.08 ? 0 : op)
    }

    if (this.modelRoot && this.model) {
      const root = this.modelRoot; const m = this.model
      const beat = this.t * 3.2
      // 情绪弱化：纯音乐/忧伤时角色动画幅度压低，作为画面点缀。
      const moodScale = 1 - this.moodBlend * 0.75
      const amp = (singing ? 1 : 0.15) * moodScale
      // 身体晃动幅度减半（脚固定在 y=0，垂直压缩与倾斜都收敛）；amp 本身不变，尾巴幅度不受影响。
      const squash = 1 + B.beat * 0.006 * amp
      // 固定基准尺寸：不随容器高度（播放栏显隐 / 有无歌词）变化，保证松鼠大小恒定；
      // 仅在极窄屏时按比例缩小，避免左右裁切。
      const fit = Math.min(1.032, this.w / 520, 1.35)
      root.scale.set(fit, fit * squash, fit)
      // 整体不倾斜（脚固定在 y=0）；头部只做极小幅度转动，避免切片错位露底。
      root.rotation.z = 0
      root.position.y = 0 // 脚始终踩在舞台上
      // 接触阴影随能量轻微呼吸（脚越用力，阴影略深），强化支撑感。
      if (this.contactShadow?.material) this.contactShadow.material.opacity = 0.38 + B.bass * 0.12
      // 轻微头转动（点头 + 小幅偏航），幅度限制在极小范围（约 1.5°~2°），防止多切片模型露底。
      const headYaw = Math.sin(beat * 0.5) * (0.018 + B.mid * 0.012) * amp
      const headPitch = Math.sin(beat * 1.5) * (0.010 + B.beat * 0.012 + this.mouth * 0.006) * amp
      m.rotation.y = clamp(headYaw, -0.03, 0.03)
      m.rotation.x = clamp(headPitch, -0.02, 0.02)
      m.rotation.z = 0
      // 尾巴（独立网格）：保持原幅度，随 bass 轻微摇摆。
      if (this.tailMesh) this.tailMesh.rotation.z = Math.sin(this.t * 2.2) * (0.05 + B.bass * 0.12) * amp
    }
    // 形态键每帧覆盖。嘴部按歌曲情绪分流：
    //   欢快强唱 → mouth_open；忧伤轻声 → mouthSingSoft（微张）+ browCalm（眉毛下压）；
    //   两者互斥，用 sadBlend 平滑过渡，避免切歌跳变。
    const mouthRaw = this.mouth
    const openW = mouthRaw * (1 - this.sadBlend)          // 正常张嘴
    // 忧伤微张：mouthSingSoft 形变本身是"微张"（相对 Basis 闭得更小），
    // 需要更高权重才看得出来。用抬高的映射：低能量也有明显开度，强拍张到接近满。
    const softBoost = clamp(0.35 + mouthRaw * 1.15, 0, 1) // 0.35 起步 → 峰值接近 1
    const softW = softBoost * this.sadBlend
    const browW = this.sadBlend * (0.8 + B.energy * 0.2)  // 眉毛下压（更深）
    for (const mt of this.morphs) {
      const inf = mt.mesh.morphTargetInfluences
      if (!inf || inf[mt.index] === undefined) continue
      let w: number
      switch (mt.kind) {
        case 'mouth':     w = openW; break
        case 'mouthSoft': w = softW; break
        case 'brow':      w = browW; break
        case 'blink':     w = this.blink; break
        case 'ear':       w = this.ear; break
      }
      if (/close|closed|闭|shut/i.test(mt.name)) w = 1 - w
      inf[mt.index] = clamp(w, 0, 1)
    }
    // 灯光：bass 驱动聚光、beat 闪光；情绪模式下灯光收敛/变冷。
    const lightDim = 1 - this.moodBlend * 0.5
    if (this.keyLight) this.keyLight.intensity = (1.8 + B.bass * 0.9 + B.beat * 0.6) * lightDim
    if (this.spotLight) this.spotLight.intensity = (1.4 + B.bass * 1.2 + B.beat * 0.8) * lightDim
    if (this.rimLight) this.rimLight.intensity = (1.0 + B.treble * 0.8) * lightDim
    // 镜头：纯音乐/忧伤时稍微拉远，不要怼脸特写，角色退为点缀。
    if (this.camera) {
      const baseZ = this.w / this.h < 0.9 ? 4.2 : 3.3
      // 镜头拉远只针对萤火虫之夜（ambient）；忧伤模式保持与欢快相同的角色大小。
      const targetZ = baseZ + this.ambientBlend * 1.1
      this.camera.position.z = easeApproach(this.camera.position.z, targetZ, dt, 1.2)
    }
    if (this.bgMat) {
      const u = this.bgMat.uniforms
      u.uTime.value = this.t; u.uBass.value = singing ? B.bass : 0
      u.uMid.value = singing ? B.mid : 0; u.uTreble.value = singing ? B.treble : 0
      u.uBeat.value = singing ? B.beat : 0
      u.uPalette.value = this.paletteT
      u.uTint.value = this.barWeight
      u.uMood.value = this.moodBlend
      u.uSad.value = this.sadBlend
      u.uAmbient.value = this.ambientBlend
    }

    this.renderer.render(this.scene, this.camera)
    // ambient 满强度时，普通粒子/频谱淡出，萤火虫层成为唯一主角。
    this.drawParticles(singing, q, 1 - this.ambientBlend)
    this.drawSpectrum(singing, 1 - this.ambientBlend)
    this.drawFireflies(q)
  }
  private _last = 0

  /** 频谱可视化：舞台底部两侧的镜像频谱条，半透明不遮挡主体。 */
  private drawSpectrum(singing: boolean, fade: number = 1): void {
    const c = this.stage
    if (!c) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    const dpr = Math.min(this.quality?.dprCap ?? 2, window.devicePixelRatio || 1)
    const w = this.w, h = this.h
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (!singing || this.ctx.config().spectrum === false || this.quality?.quality === 'static' || !this.lastFreq.length || fade <= 0.01) return
    const B = this.bands
    // 情绪弱化：纯音乐/忧伤时频谱更淡，把焦点让给氛围与音乐。
    const moodAlpha = (1 - this.moodBlend * 0.5) * fade
    // 频谱固定在舞台中心（不随松鼠侧移），作为"舞台声场"存在，避免贴边/出框。
    const cx = w * 0.5
    const baseY = h * 0.82
    const n = Math.max(1, Math.floor(this.lastFreq.length / 2))
    const step = Math.max(1, Math.floor(this.lastFreq.length / n))

    // ① 脚下椭圆声波环：随 bass 脉冲扩散，柔和不抢主体。
    for (let r = 0; r < 3; r++) {
      const pulse = (this.t * 0.5 + r / 3) % 1
      const rx = w * (0.09 + pulse * 0.13) * (0.85 + B.bass * 0.25)
      ctx.globalAlpha = (1 - pulse) * (0.08 + B.bass * 0.12) * moodAlpha
      ctx.strokeStyle = r % 2 ? '#ffcf8f' : '#ff9a52'
      ctx.lineWidth = 1.2
      ctx.beginPath()
      ctx.ellipse(cx, baseY, rx, rx * 0.2, 0, 0, 6.283)
      ctx.stroke()
    }

    // ② 圆点频谱：画在树根"前方"（下半弧，靠近观众一侧），不再藏在松鼠/树根后面。
    const dots = 28
    const rx = Math.min(w * 0.26, 240)
    const ry = rx * 0.26
    for (let i = 0; i < dots; i++) {
      // 下半弧（π ~ 2π）：sin 为负 → py 落在 baseY 下方，即树根前缘。
      const a = Math.PI * (1.08 + 0.84 * i / (dots - 1))
      let v = 0
      for (let j = 0; j < step; j++) v = Math.max(v, this.lastFreq[i * step + j] || 0)
      const amp = v / 255
      const px = cx - Math.cos(a) * rx
      const py = baseY - Math.sin(a) * ry - amp * h * 0.05
      const rad = 1.2 + amp * 2.6
      ctx.globalAlpha = (0.10 + amp * 0.35) * moodAlpha
      const grad = ctx.createRadialGradient(px, py, 0, px, py, rad * 2)
      grad.addColorStop(0, '#fff0c0')
      grad.addColorStop(1, 'rgba(255,154,82,0)')
      ctx.fillStyle = grad
      ctx.beginPath(); ctx.arc(px, py, rad * 2, 0, 6.283); ctx.fill()
    }
    ctx.globalAlpha = 1
  }

  /** 前景粒子层：音符/星光/落叶。 */
  private drawParticles(singing: boolean, q: Quality, fade: number = 1): void {
    const c = this.stage
    if (!c) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    const density = clamp(Number(this.ctx.config().particles ?? 1), 0, 2) * (this.ctx.config().spectrum === false ? 0.6 : 1)
    const count = Math.round((this.quality?.particleCount ?? 0) * density)
    this.particles.resize(count)
    const dpr = Math.min(this.quality?.dprCap ?? 2, window.devicePixelRatio || 1)
    const w = this.w, h = this.h
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    if (!singing || q === 'static' || !count || fade <= 0.01) return
    this.particles.update(1 / 60, this.bands.bass, this.bands.treble, this.bands.energy)
    const B = this.bands
    for (const p of this.particles.items) {
      const x = p.x * w, y = p.y * h
      const alpha = clamp(p.z * (0.25 + B.energy * 0.5) * (1 - this.lyricsWeight * 0.35) * (1 - this.moodBlend * 0.45) * fade, 0, 0.85)
      ctx.globalAlpha = alpha
      if (p.kind === 0) { // 音符
        ctx.fillStyle = p.phase > 3 ? '#ffd166' : '#ff9fb0'
        ctx.font = `${(14 + p.size * 10) * p.z * Math.min(1, w / 500)}px serif`
        ctx.fillText(p.phase > 3 ? '♪' : '♫', x, y)
      } else if (p.kind === 1) { // 星光
        const r = (1 + p.size * 2) * p.z
        ctx.fillStyle = B.treble > 0.4 ? '#fff4d6' : '#ffcf8f'
        ctx.beginPath(); ctx.arc(x, y, r, 0, 6.283); ctx.fill()
      } else { // 落叶
        ctx.fillStyle = '#d98a55'
        ctx.save(); ctx.translate(x, y); ctx.rotate(p.phase + this.t)
        ctx.beginPath(); ctx.ellipse(0, 0, 5 * p.z, 2.2 * p.z, 0, 0, 6.283); ctx.fill(); ctx.restore()
      }
    }
    ctx.globalAlpha = 1
  }

  /** 萤火虫之夜（纯音乐模式）：满屏萤火虫 + 少量音符点缀，随音乐节奏飞舞。
   *  转场时萤火虫从松鼠位置（中心偏下）飞散，模拟"化为萤火虫"。 */
  private drawFireflies(q: Quality): void {
    if (this.ambientBlend <= 0.01) return
    const c = this.stage
    if (!c) return
    const ctx = c.getContext('2d')
    if (!ctx) return
    const dpr = Math.min(this.quality?.dprCap ?? 2, window.devicePixelRatio || 1)
    const w = this.w, h = this.h
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const B = this.bands
    const density = clamp(Number(this.ctx.config().particles ?? 1), 0.5, 2)
    const baseN = Math.round((this.quality?.particleCount ?? 0) * 2.6 * density)
    const n = q === 'static' ? Math.round(baseN * 0.4) : baseN
    this.fireflies.resize(n)
    // 转场飞散系数：ambientBlend 越接近 1，萤火虫越自由分布；接近 0 时聚集在松鼠处。
    // 萤火虫是主角时不走"从松鼠飞散"转场，直接铺满全屏。
    const scatter = this.leadFirefly ? 1 : this.ambientBlend
    this.fireflies.update(1 / 60, B.bass, B.mid, B.beat)
    const cx = w * 0.5, cy = h * 0.42 // 松鼠大致位置
    // 主色随情绪微调（暖金 → 略偏冷时加一点青）
    const warmR = 255, warmG = 214, warmB = 150
    const tint = this.sadBlend * 0.3
    for (const f of this.fireflies.items) {
      // 飞散转场：从松鼠位置向外插值到自由分布位置
      const freeX = f.x * w, freeY = f.y * h
      const px = lerp(cx, freeX, scatter)
      const py = lerp(cy, freeY, scatter)
      // 闪烁：正弦相位 + bass 脉冲 + 节拍齐亮波纹
      const twinkle = 0.5 + 0.5 * Math.sin(f.phase)
      const pulse = 0.55 + B.bass * 0.5 + B.beat * 0.35
      const alpha = clamp(f.z * twinkle * pulse * this.ambientBlend, 0, 0.9)
      const r = (1.8 + f.size * 3.0) * f.z
      if (f.note) {
        // 少量音符点缀
        ctx.globalAlpha = alpha * 0.85
        ctx.fillStyle = `rgb(${warmR},${Math.round(warmG - tint * 40)},${Math.round(warmB + tint * 30)})`
        ctx.font = `${(12 + f.size * 8) * f.z}px serif`
        ctx.fillText(f.phase > 3 ? '♪' : '♫', px, py)
      } else {
        // 萤火虫：径向渐变光晕 + 亮核
        const grad = ctx.createRadialGradient(px, py, 0, px, py, r * 3)
        const cr = Math.round(warmR - tint * 60), cg = Math.round(warmG - tint * 20), cb = Math.round(warmB + tint * 50)
        grad.addColorStop(0, `rgba(255,250,225,${alpha})`)
        grad.addColorStop(0.35, `rgba(${cr},${cg},${cb},${alpha * 0.55})`)
        grad.addColorStop(1, `rgba(${cr},${cg},${cb},0)`)
        ctx.globalAlpha = 1
        ctx.fillStyle = grad
        ctx.beginPath(); ctx.arc(px, py, r * 3, 0, 6.283); ctx.fill()
        // 亮核
        ctx.globalAlpha = alpha
        ctx.fillStyle = '#fffbe8'
        ctx.beginPath(); ctx.arc(px, py, r * 0.4, 0, 6.283); ctx.fill()
      }
    }
    ctx.globalAlpha = 1
  }

  private renderInfo(): void {
    if (!this.info) return
    const s = this.ctx.getState()
    const title = document.createElement('div'); title.className = 'srp-squirrel-title'; title.textContent = s.title || '未在播放'
    const artist = document.createElement('div'); artist.className = 'srp-squirrel-artist'; artist.textContent = s.artist || '森林音乐会 · 待机中'
    this.info.replaceChildren(title, artist)
  }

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
    if (this.view !== 'lyrics' || !s.lyricsReady) { this.lyricPanel.style.visibility = 'hidden'; return }
    this.lyricPanel.style.visibility = 'visible'
    const key = s.contentKey
    if (key !== this.lyricKey) {
      this.lyricKey = key
      this.lyricLines.replaceChildren()
      const ly = this.ctx.lyrics()
      if (!ly) {
        const empty = document.createElement('div'); empty.className = 'srp-lyric-empty'; empty.textContent = '此曲目暂无歌词'; this.lyricLines.append(empty)
      } else if (!ly.synced) {
        const plain = document.createElement('div'); plain.className = 'srp-lyric-plain'; plain.textContent = ly.plain || ''; this.lyricLines.append(plain)
      } else {
        ly.lines.forEach((line) => {
          const el = document.createElement('div'); el.className = 'srp-lyric-line'
          // 逐字高亮：按字符切 span，宽度不变（不用改字号字重，避免抖动）。
          const chars = [...(line.text || '·')]
          for (const ch of chars) { const sp = document.createElement('span'); sp.className = 'srp-ly-char'; sp.textContent = ch; el.append(sp) }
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
        // 唱过的行清除逐字高亮，避免"唱过还亮着"
        if (i < idx) el.querySelectorAll('.srp-ly-char.lit').forEach((c) => c.classList.remove('lit'))
      })
      const cur = rows[idx] as HTMLElement | undefined
      if (cur && this.lyricLines) {
        const target = cur.offsetTop - this.lyricLines.clientHeight / 2 + cur.clientHeight / 2
        this.lyricLines.scrollTo({ top: Math.max(0, target), behavior: this.ctx.motion() === 'reduced' ? 'auto' : 'smooth' })
      }
    }
    // 当前行逐字进度：按 positionSec 在当前行时长内均分给字符。
    const ly = this.ctx.lyrics()
    if (ly?.synced && idx >= 0 && ly.lines[idx]) {
      const line = ly.lines[idx]
      const next = ly.lines[idx + 1]
      const dur = Math.max(1, (next ? next.startMs : line.startMs + 3000) - line.startMs)
      const eff = s.positionSec * 1000 - ly.offsetMs
      const prog = clamp((eff - line.startMs) / dur, 0, 1)
      const row = this.lyricLines.querySelectorAll('.srp-lyric-line')[idx]
      if (row) {
        const chars = row.querySelectorAll('.srp-ly-char')
        const lit = Math.floor(prog * chars.length)
        chars.forEach((ch, i) => ch.classList.toggle('lit', i <= lit))
      }
    }
  }
}
