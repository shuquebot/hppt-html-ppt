[English](protocol.md) | 简体中文

# 协议参考

面向稿件作者的 HPPT 翻页协议与包格式第 1 版精简说明。完整规范见 HPPT 仓库中的 `spec/hppt-v1.md`（https://www.hppt.dev）。

## 1. 协议对象

```ts
window.hppt = {
  version: 1,                       // 可选；缺省即 1
  steps: 12,                        // 或 [{ title, note, page }, ...]；1–2000 项
  goto(index) { /* 显示第 index 步的最终状态；可返回 Promise */ },
  title: 'Deck title',              // 可选；缺省为 document.title
  minutes: 12,                      // 可选；播放器的默认倒计时
  permissions: ['microphone'],      // 可选；目前只有 "microphone"
}
```

- `steps[i].title` 显示在讲者视图的步骤列表中（播放器截断到 80 字符）；`note` 是讲者备注（纯文本，可换行，截断到 4000 字符）；`page` 是该步所属的页码（从 1 开始）。
- 在窗口 `load` 事件之前定义该对象：放在同步脚本里，或在 `DOMContentLoaded` 时定义。
- 第一次调用 `goto` 之前显示第 0 步。
- `goto(i)` 必须能从任意一步到达任意一步，画面只取决于 `i`；调用两次画面相同。
- 单步前进可以有动画（建议不超过 800 ms），跳转和后退应直接到位。若 `goto` 返回 Promise，在过渡结束时 resolve；播放器最多等 5 秒。
- 绝不自行改变步骤。循环背景动画可以保留。
- 直接在浏览器里看时的键盘处理也必须经过 `goto`。播放器从不把键盘焦点交给稿件。
- 标题和备注一律按纯文本显示，不要在里面写 HTML。

## 2. 参考运行时标记

运行时（`assets/hppt-runtime.js`）根据标记生成 `window.hppt`。把它原样内联在 `<body>` 末尾。

```html
<section class="hppt-slide" data-title="Why now">
  <h1>Why now</h1>
  <p class="hppt-step">Costs fell tenfold</p>
  <p class="hppt-step" data-step="pair">Revealed together…</p>
  <p class="hppt-step" data-step="pair">…with this one</p>
  <aside class="hppt-note">Pause and ask the room.</aside>
</section>
```

- 每个 `.hppt-slide` 是一页，贡献 1 步，每个逐条出现的分组再加 1 步。
- `.hppt-step` 按文档顺序出现；`data-step` 相同的元素组成一组，在组内第一个元素的位置一起出现。
- 每页第一个 `.hppt-note` 成为该页第一步的备注。
- 页标题取 `data-title`，没有则取第一个 `h1`–`h3` 的文字。

| 运行时设置 | 位置 | 含义 |
|---|---|---|
| `hppt-active` | 当前 `.hppt-slide` | 显示这一页。 |
| `hppt-shown` | 已出现的 `.hppt-step` | 显示这个元素。之前的页全部显示，之后的页全部隐藏。 |
| `hppt-jump` | `<html>` | 上一次移动不是单步前进：关闭过渡。 |
| `hppt:step` 事件 | `window` | `detail = { index, page, from }`。按 `index` 画最终状态。 |

运行时还处理 → ↓ PageDown 空格 Enter（前进）、← ↑ PageUp Backspace（后退）、Home 和 End，以及打开第 N 步的 `#hppt=N` 深链接（方便截图）。

每份使用运行时的稿件至少需要的 CSS：

```css
.hppt-slide { position: fixed; inset: 0; opacity: 0; visibility: hidden; transition: opacity .5s; }
.hppt-slide.hppt-active { opacity: 1; visibility: visible; }
.hppt-step { opacity: 0; transition: opacity .5s, transform .5s; }
.hppt-step.hppt-shown { opacity: 1; }
.hppt-note { display: none; }
.hppt-jump .hppt-slide, .hppt-jump .hppt-step { transition: none; }
```

确定地驱动 canvas 或图表：

```js
addEventListener('hppt:step', function (e) {
  var i = e.detail.index
  drawChart(i >= 4 ? 'all-series' : 'first-series') // 只取决于 i，与历史无关
})
```

## 3. 视口

- **自适应（默认）。** 播放器把整块放映屏幕按其自身尺寸和比例交给稿件。用 `vw`、`vh`、`%`、`min()`、`clamp()` 或 `--u: min(1vw, 1.7778vh)` 这样的单位排版，并检查 4:3、16:9、16:10 和 21:9。
- **固定画布（仅在用户要求时）。** 加 `<meta name="hppt-viewport" content="width=1920, height=1080">`（320 × 240 到 7680 × 4320）。播放器按这个尺寸渲染，等比缩放并加黑边。使用运行时时把各页包进 `<div class="hppt-stage">`，它是按窗口缩放的 1920 × 1080 画布；meta 也写 1920 × 1080 与之一致。

## 4. 沙箱与离线规则

播放器在 `<iframe sandbox="allow-scripts">`（不含同源权限）中运行稿件，并使用以下策略：

```
default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:;
style-src 'unsafe-inline' data: blob:; img-src data: blob:; media-src data: blob:;
font-src data: blob:; connect-src data: blob:; worker-src blob: data:;
frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```

上面是基础策略。HPPT 0.2.0+ 导入工程 ZIP 时会解析静态相对路径，并允许当前稿件加载自己的图片和媒体。源码中请保留独立素材。网络、框架、插件、弹窗、下载和表单提交受限。不要依赖持久存储。

## 5. 媒体与麦克风

- 照常使用 `<audio>`、`<video>` 和 Web Audio。输出设备由播放器选择：绝不调用 `setSinkId`，也不要枚举输出设备。
- 第 0 步显示之前不要出声。在需要声音的那一步的 `goto`（或 `hppt:step`）中开始和停止播放，跳页才能保持确定。
- 播放器可能随时静音或暂停稿件（黑屏、预览）。稿件无须处理。

使用麦克风必须声明，并且要能平稳降级：

```js
window.hppt.permissions = ['microphone'] // 使用运行时时：紧跟在运行时脚本之后设置
navigator.mediaDevices.getUserMedia({ audio: true })
  .then(function (stream) { /* 可视化或录音 */ })
  .catch(function () { /* 显示静态替代画面；稿件必须仍然可用 */ })
```

- 在 `window.hppt.permissions`（或包清单的 `permissions`）中声明 `"microphone"`。
- 只要音频。摄像头请求总会被拒绝。
- `getUserMedia` 可能被拒绝，也可能返回静音轨道（预览、体检、麦克风被拔出时）。
- 不要选择设备：`enumerateDevices` 只返回一个虚拟设备，真实麦克风由用户在播放器中选择。

## 6. 独立媒体与旧版包

工程 ZIP 以 `index.html` 为入口，相对路径引用素材。用 HPPT 打开并另存为普通 `.hppt`，独立媒体存放在 `hppt/2` 包的 `assets/` 下，播放协议仍为 v1。

### 仅适用于旧版 hppt/1

一个 ZIP 文件，只含以下条目且按此顺序：`manifest.json`（第一个）、`index.html`、可选的 `cover.png`（1280 × 720）。只允许 Stored 或 Deflate。`scripts/pack.py` 负责生成。

| 清单字段 | 说明 |
|---|---|
| `format` | `hppt/1` |
| `protocol` | `1` |
| `title` | 必填，最多 120 字符。 |
| `entry` | `index.html` |
| `files` | 除清单外每个文件的字节数和小写十六进制 SHA-256。 |
| `lang` | BCP 47 标签，例如 `en`、`zh-CN`。 |
| `steps`、`pages`、`outline` | 静态统计；与运行时不一致时以运行时为准。 |
| `media` | `{ "audio": bool, "video": bool }` |
| `permissions` | `[]` 或 `["microphone"]` |
| `viewport` | 仅固定画布：`{ "width": 1920, "height": 1080 }`。 |
| `minutes`、`fonts`、`aspect`、`created`、`generator`、`author` | 可选。`fonts` 列出内嵌字体及其许可证。 |

上限：`index.html` 16 MiB；整个包和解压总大小 24 MiB；压缩比不超过 100:1；清单 256 KiB；3 个条目；2000 步。讲者备注不写进清单，稿件是唯一来源。
