// Sonrai 播放样式插件 SDK v1 类型定义（自包含副本，随插件仓库发布）。
// 来源：Sonrai 主库 apps/web/src/plugins/types.ts。升级 SDK 时请同步更新。
export type ContentType = 'music' | 'audiobook'


// ---------- 清单 ----------
export type PluginCapability = 'assets' | 'raf' | 'audio-analysis' | 'storage' | 'lyrics'
export type PluginSlot = 'stage' | 'backdrop' | 'overlay' | 'headerAction'

export interface PluginManifest {
  id: string
  name: string
  description: string
  version: string
  author: string
  license: string
  sdk: string
  engine?: { webgl?: 'none' | 'webgl' | 'webgl2' }
  entry?: string // 入口文件名（默认 entry.js）
  style?: string // 包内 CSS 文件名（loader 自动注入）
  capabilities: PluginCapability[]
  slots: PluginSlot[]
  media: ContentType | 'both'
  icon: string // IconName
  configSchema?: Record<string, unknown>
  defaults?: Record<string, unknown>
  fallback?: string
}

// ---------- 状态与事件 ----------
export interface PluginMedia {
  id: number
  collectionId: number
  title: string
  artist: string
  hasArtwork: boolean
  contentType: ContentType
}

export interface PluginState {
  playing: boolean
  positionSec: number
  durationSec: number
  rate: number
  volume: number
  contentKey: string        // 切歌/切书标识；插件据此重置乐句等状态
  currentItem: PluginMedia | null
  title: string
  artist: string
  artworkUrl: string        // 当前封面 URL（无封面时为空串）
  contentType: ContentType
  bookTitle: string | null
  theater: boolean
  expanded: boolean
  /** 宿主当前视图：播放页 / 歌词页（由底部 tab 决定）。 */
  view: 'play' | 'lyrics'
  /** 当前曲目第一行歌词的毫秒偏移；无歌词/未加载时为 -1。 */
  firstLyricMs: number
  /** 歌词是否已加载完成（含"确认无歌词"）。 */
  lyricsReady: boolean
}

/** 插件读取的同步歌词行（与 api.Lyrics 同形，宿主代管缓存）。 */
export interface PluginLyrics {
  synced: boolean
  offsetMs: number
  lines: { startMs: number; text: string }[]
  plain?: string
}

export type PluginEventType =
  | 'play' | 'pause' | 'trackchange' | 'seek' | 'ratechange' | 'volumechange'
  | 'configchange' | 'visibilitychange' | 'resize'

export type MotionMode = 'full' | 'reduced' | 'static'

// ---------- 运行时上下文 ----------
export interface PluginContext {
  readonly id: string
  readonly manifest: PluginManifest
  getState(): PluginState
  subscribe(listener: () => void): () => void
  on(event: PluginEventType, cb: (payload?: unknown) => void): () => void
  /** 当前曲目歌词（可能为 null）；需声明 lyrics 能力。 */
  lyrics(): PluginLyrics | null
  /** 0..1 音量包络；未授予 audio-analysis 或未起播时返回 0。 */
  amplitude(): number
  /** 归一化频段（低频→高频，0..255）；未授权时返回空数组。 */
  frequencies(): Uint8Array
  raf(cb: (t: number) => void): () => void
  setConfig(patch: Record<string, unknown>): void
  config(): Record<string, unknown>
  motion(): MotionMode
  showOSD(msg: string): void
  log(level: 'warn' | 'error', msg: string): void
}

// ---------- 插件控制器 ----------
export interface PluginController {
  /** 舞台等插槽：往 container 内挂 DOM/canvas，启动动画。 */
  mount(container: HTMLElement, ctx: PluginContext): void
  /** 状态或配置变化，增量更新（ctx.getState() 取最新值）。 */
  update?(ctx: PluginContext, changed: ReadonlySet<keyof PluginState | 'config'>): void
  onEvent?(event: PluginEventType, payload: unknown, ctx: PluginContext): void
  resize?(width: number, height: number, ctx: PluginContext): void
  /** 必须释放：RAF、监听器、WebGL 资源、DOM。 */
  destroy(): void
}

export type PluginFactory = (ctx: PluginContext) => PluginController
