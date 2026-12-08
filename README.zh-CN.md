# HEIC Preview

![heic-preview-cover](heic-preview-cover.png)

[English](README.md) · **简体中文** · [☕ 赞助](#sponsor)

让 `.heic` / `.heif` 在 Obsidian 里像 `.png` 一样用：点开就能看、能缩放、能嵌进笔记。

Obsidian 用 Chromium 渲染图片，而 Chromium **没有任何 HEVC/HEIF 解码器**（专利授权原因）。所以未装插件时，`.heic` 打开是空白页，`![[照片.heic]]` 也只显示一张坏掉的附件卡片。本插件把 [libheif](https://github.com/strukturag/libheif)（内含 libde265 解码器）编译成 **WebAssembly** 打包进来，在 Obsidian 进程内完成解码：

- 不联网、不上传、无遥测
- 不依赖外部程序，不需要 macOS 的 `sips`、ImageMagick 或 QuickLook
- 全部代码打进单个 `main.js`

## 功能

| | |
| --- | --- |
| **像原生图片一样打开** | 在文件列表点击 `.heic` / `.heif` / `.hif`，打开的是真正的图片视图，不是空白标签页。 |
| **缩放与平移** | 滚轮 / 触控板捏合，以光标为锚点缩放（0.02×–40×）；拖拽平移；双击在「适应窗口」与「100%」之间切换；快捷键 `+` `-` `0` `1`。 |
| **笔记内嵌** | `![[照片.heic]]`、`![[照片.heic\|300]]`、`![[照片.heic\|300x200]]`、`![](照片.heic)` 均可正常显示；点击图片可打开原文件。 |
| **转成 PNG** | 命令面板与文件右键菜单：把当前 HEIC 无损转成 PNG，输出到同目录。 |
| **二次打开极快** | 内存 LRU（192 MB）+ 磁盘缓存（默认 512 MB）；重启 Obsidian 后依然秒开。 |
| **支持弹出窗口** | Obsidian 的 popout 窗口同样生效，不只是主窗口。 |
| **坏文件不炸** | 损坏的 HEIC 只显示行内错误提示，不会把解码器搞崩、影响后续文件。 |

## 安装

### 从社区插件市场

插件上架后：**设置 → 第三方插件 → 浏览**，搜索 **HEIC Preview**。

### 手动安装

1. 从 [最新 Release](../../releases/latest) 下载 `main.js`、`manifest.json`、`styles.css`；
2. 放进 `<你的仓库>/.obsidian/plugins/heic-preview/`；
3. 重启 Obsidian，在 **设置 → 第三方插件** 中启用。

> 目录名必须与 `manifest.json` 里的 `id` 一致，否则 Obsidian 不认。

### BRAT（尝鲜版）

在 [BRAT](https://github.com/TfTHacker/obsidian42-brat) 里添加 `ChuanfuChen/obsidian-heic-preview`。

## 使用

**打开文件** —— 文件列表里直接点击，或在文件右键菜单里选择「在新标签页打开」。

**嵌入笔记**

```markdown
![[IMG_0042.heic]]
![[IMG_0042.heic|300]]
![[IMG_0042.heic|300x200]]
![](attachments/IMG_0042.heic)
```

**转换** —— 右键 HEIC 文件 → 「转换为 PNG」，或在命令面板执行。

## 设置项

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 输出格式 | 自动 | 有透明通道输出 PNG，否则 JPEG |
| JPEG 质量 | 0.92 | 仅 JPEG 生效 |
| 最大边长 | 不限制 | 渲染前先降采样，适合超大图 |
| 接管笔记内嵌 | 开 | 关闭后嵌入退回普通文件链接卡片 |
| 显示信息角标 | 开 | 右下角显示尺寸、体积、输出格式 |
| 磁盘缓存 | 开 | 缓存可跨重启复用 |
| 磁盘缓存上限 | 512 MB | 超出后按最近使用时间清理 |

缓存键包含路径、mtime、文件大小、输出格式、质量与最大边长，因此**改动任何输出设置都会自动失效旧缓存**，不会出现「改了质量还是旧图」。

## 实现原理

```
.heic 字节流
  → libheif（WebAssembly，已内联）→ RGBA 像素
  → canvas → PNG / JPEG
  → Blob → object URL
  → <img>，对 Chromium 而言与一张真 PNG 没有区别
```

几个关键取舍：

- **选 `libheif-js/wasm-bundle` 而非 `heic2any`**：`heic2any` 依赖 Web Worker，在 Obsidian 的 CSP 与打包环境下容易失效；`heic-decode` 依赖 Node 的 `fs`。wasm-bundle 把 `.wasm` 以 base64 内联，产物只有 `main.js` 一个文件，正好符合插件只能带三件套的限制。
- **解码串行排队**：WASM 解码会阻塞渲染线程，一屏十张图并发会连续卡顿；插件用队列串行化，并对同一文件的并发请求做 Promise 复用。
- **视图自绘**：Obsidian 自带图片视图的缩放/平移绑死在它自己的 `<img>` 加载流程上（依赖 `naturalWidth`），HEIC 走不通，因此用 `FileView` + `transform` 重做了一套等价交互。
- **两条嵌入路径**：`![[a.heic]]` 会被 Obsidian 渲染成文件卡片（扩展名不在它的图片列表里），`![](a.heic)` 渲染成裂图。插件用 markdown 后处理器 + `MutationObserver` 双保险覆盖两者，包括实时预览（Live Preview）。

## 兼容性与限制

- **仅桌面端** —— 打包产物保留 libheif 的 Node 分支（`require('fs')`），因此 `isDesktopOnly: true`。
- **首次解码耗时** 约 80–150 ms（12 MP），48 MP 约 0.4–1 s；之后走缓存。
- **色彩** 输出为 8bit sRGB，HDR / 10bit / 广色域会被压缩，适合阅读，不适合色彩校对。
- **HEIC 序列** 只解码主图，不播放动画。
- **扩展名冲突** 若其他插件也注册了 `heic`，后加载者生效。

## 开发

```bash
npm install
npm run dev        # 监听构建
npm run build      # 类型检查 + 生产构建（压缩）
npm run lint       # 官方 eslint-plugin-obsidianmd 规则（当前 0 error）
```

集成测试会把**构建产物加载进真实 Chromium**（配一个最小 Obsidian API 影子层）跑通全链路：

```bash
npm i -D playwright && npx playwright install chromium
npm test
```

`test/fixtures/real1.heic` 为可选样本，缺失时自动跳过 iPhone 样张用例。

<a id="sponsor"></a>

## 赞助

插件免费、MIT 许可、不带遥测。赞助完全自愿，也不会解锁任何功能——只是请我喝杯咖啡。

**支付宝 / 微信支付**

| 支付宝 | 微信支付 |
| :---: | :---: |
| <img src="assets/sponsor/alipay.png" width="220" alt="支付宝收款码"> | <img src="assets/sponsor/wechat.png" width="220" alt="微信赞赏码"> |

用对应 App 扫码即可；在电脑上看 README 时，直接拿手机对着屏幕扫。目前只支持支付宝和微信，暂不接受银行卡和银行转账。

金额随意，不捐也完全不影响使用。谢谢你把插件用起来。

## 许可证

插件代码为 [MIT](LICENSE)。

`main.js` 内打包了 **libheif-js**（libheif 的 WebAssembly 构建），遵循 **LGPL-3.0**。再分发条款、打包的版本号以及如何获取对应源码，见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。
