# 森林音乐会插件（official.forest-concert）

Sonrai 播放样式插件：**加载真实 3D 模型 `squirrel-singer.glb`**，让小松鼠拿着杯子麦克风在播放器上唱歌。

## 功能
- WebGL / three.js 渲染 GLB 模型（chibi 萌系小松鼠 + 咖啡杯麦克风）
- 唱歌动画：点头 / 身体摇摆随音频振幅与节拍变化；前奏（第一行歌词前）只倾听
- 聚光灯 + 飘动音符随能量增强；支持播放 / 歌词两种布局（由宿主底部 tab 驱动）
- 静止 / 低电量 / 车机环境自动降帧；WebGL 不可用时显示友好提示
- 完全离线：three.js 与 GLB 均打包在插件 zip 内，不依赖外网 CDN
- 版本化入口/资源 URL：避免浏览器 1 小时缓存导致旧版本残留
- CSP 兼容：Sonrai 的 connect-src 不含 blob:，改用 TextureLoader 加载内嵌贴图，避免模型变白
- 纹理已转为通用 JPEG 并压缩（23MB → 1.9MB），整包约 2.7MB，兼容不支持 WebP 的浏览器
- 支持 Blender 形态键（morph target）：`mouth_open`（=1 张嘴）由音频振幅驱动，`blink`（=1 闭眼）定时眨眼；自动识别 close 类键并反相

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
- `squirrel-singer.glb` 原始模型：23MB（纹理为未压缩 WebP）
- `assets/squirrel-singer.glb`：优化版，几何不变，纹理转为 JPEG（兼容所有浏览器）
- 形态键：用 Blender 导出带张嘴形态键的 GLB 覆盖 `assets/squirrel-singer.glb` 并重新打包即可；名称含 mouth/open/张嘴/唱 的键会自动驱动
- `assets/three.bundle.js`：three.js r187 + GLTFLoader 的 ESM bundle（minified，796KB）

## 配置项
- 音量灵敏度 / 显示歌名歌手 / 频谱与粒子 / 粒子密度 / 车机高画质
- **主角动物**：松鼠歌手（默认）/ 萤火虫（森林主角，萤火虫成为画面主角、松鼠淡出）
- **情绪识别分支**：启用歌曲情绪识别、忧伤歌曲收敛表情开关、纯音乐萤火虫之夜开关
