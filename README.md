# 森林音乐会插件（official.forest-concert）

Sonrai 播放样式插件：**森林主题音乐可视化舞台**。加载真实 3D 模型 `squirrel-singer.glb`，
让小松鼠拿着杯子麦克风在舞台上唱歌；纯音乐或选择「萤火虫」主角时，切换为满屏萤火虫的森林之夜。

## 功能
- WebGL / three.js 渲染 GLB 模型（chibi 萌系小松鼠 + 咖啡杯麦克风）
- 唱歌动画：点头 / 身体摇摆随音频振幅与节拍变化；前奏（第一行歌词前）只倾听
- **张嘴/闭嘴跟随节奏**：由 bass 节拍估算 BPM，节奏快则张合急促、节奏慢则舒缓
- **形态键表情**：`mouth_open`（张嘴唱）、`mouthSingSoft`（忧伤微张）、`browCalm`（眉毛下压）、`blink`（眨眼）、`earShake`（抖耳）；嘴部按情绪互斥切换
- **歌曲情绪识别**：自动区分欢快 / 纯音乐 / 忧伤，忧伤时冷色调 + 收敛表情；纯音乐时进入萤火虫之夜
- **主角动物可切换**：松鼠（默认）/ 萤火虫（松鼠与舞台不出现，满屏萤火虫）
- 聚光灯 + 频谱 + 分层粒子随能量增强；支持播放 / 歌词两种布局（由宿主底部 tab 驱动）
- 车机为主打场景：默认满画质不降级，仅实测帧率持续偏低才动态降档
- 静止 / 低电量 / 系统 reduced-motion 自动降级；WebGL 不可用时显示友好提示
- 完全离线：three.js 与 GLB 均打包在插件 zip 内，不依赖外网 CDN
- 版本化入口/资源 URL：避免浏览器 1 小时缓存导致旧版本残留
- CSP 兼容：Sonrai 的 connect-src 不含 blob:，改用 TextureLoader 加载内嵌贴图，避免模型变白
- 纹理已转为通用 JPEG 并压缩（23MB → 2.0MB），整包约 2.8MB，兼容不支持 WebP 的浏览器

## 安装
Sonrai 设置 → 插件 → 上传 `dist/official.forest-concert-3.0.0.zip`（conflict=replace 可覆盖升级）。
安装后在播放页样式选择器中选「森林音乐会」即可。

## 开发
```
npm install
npm run build      # src/entry.ts -> dist/entry.js
npm run validate   # manifest 校验
npm run package    # 生成 dist/official.forest-concert-3.0.0.zip
```
打 `v<version>` tag 触发 CI 校验 manifest、打包 zip、发布 Release。

## 资源说明
- `squirrel-singer.glb` 原始模型：23MB（纹理为未压缩 WebP，仅本地存档，不入包）
- `assets/squirrel-singer.glb`：优化版，几何与形态键不变，纹理转为 JPEG（兼容所有浏览器）
- 形态键：用 Blender 导出带形态键的 GLB 覆盖 `assets/squirrel-singer.glb` 并重新打包即可；
  插件自动识别 `mouth_open` / `mouthSingSoft` / `browCalm` / `blink` / `earShake` 并驱动
- `assets/three.bundle.js`：three.js r187 + GLTFLoader 的 ESM bundle（minified，796KB）

## 配置项
- 音量灵敏度 / 显示歌名歌手 / 频谱与粒子 / 粒子密度 / 车机高画质
- **主角动物**：松鼠（默认）/ 萤火虫（萤火虫始终是主角，松鼠与舞台不出现）
- **情绪识别分支**：启用歌曲情绪识别 / 忧伤歌曲收敛表情 / 纯音乐萤火虫之夜
