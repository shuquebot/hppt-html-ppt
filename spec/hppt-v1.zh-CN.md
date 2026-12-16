[English](hppt-v1.md) | 简体中文

# HPPT 演示稿协议与 `.hppt` 包格式 — 第 1 版

> 0.2.0 起支持的独立素材包见 [第 2 版容器草案](hppt-v2.zh-CN.md)。

- **状态：** 草案
- **许可：** MIT（见[许可](#11-许可)）
- **主页：** https://www.hppt.dev

> 本文是英文版的翻译，两者不一致时以英文版为准。

用 HPPT，任何人都能把演示稿做成一个 HTML 文件，可以手写，也可以交给 AI 助手做。做好的稿件能稳定放映：在普通浏览器里用方向键放，或者在 HPPT 播放器里配合演讲者视图、讲者备注、计时和第二块屏幕放。

本文定义两件事：

1. **演示稿协议**：一个很小的 JavaScript 对象 `window.hppt`，告诉播放器这份稿件有几步、怎样显示其中任意一步。
2. **`.hppt` 包**：一个 ZIP 文件，装着一份稿件、一份清单和各文件的校验值。

文中的“必须”“不得”“应当”“不应当”“可以”分别对应 RFC 2119 的 MUST、MUST NOT、SHOULD、SHOULD NOT、MAY。

---

## 1. 术语

| 术语 | 含义 |
|---|---|
| 稿件（Deck） | 一份自包含、用来放映幻灯片的 HTML 文档。 |
| 步骤（Step） | 翻页的最小单位，可以是整页，也可以是页内一条内容的出现。从 0 开始编号。 |
| 页（Page） | 观众看到的一张幻灯片。一页可以包含多步。 |
| 宿主（Host） | 放映稿件的软件，例如 HPPT 播放器、浏览器扩展、会议软件。 |
| 运行时（Runtime） | 可选的参考脚本 `hppt-runtime.js`，根据声明式标记实现本协议。 |

---

## 2. 演示稿协议（`window.hppt`，第 1 版）

### 2.1 形状

```ts
interface HpptDeck {
  /** Protocol version. Decks written against this document use 1. Missing means 1. */
  version?: 1
  /** Required. Either the number of steps, or one entry per step. 1–2000 steps. */
  steps: number | Array<{
    title?: string   // Shown in the presenter's step list. Hosts truncate to 80 characters.
    note?: string    // Speaker notes as plain text; line breaks allowed. Hosts truncate to 4000 characters.
    page?: number    // 1-based page this step belongs to. Missing means "each step is its own page".
  }>
  /** Required. Show step `index` (0-based) in its final state. May return a Promise that resolves when the step is on screen. */
  goto(index: number): void | Promise<void>
  /** Optional. Deck title. Missing means document.title. */
  title?: string
  /** Optional. Suggested talk length in minutes; hosts use it as the default countdown. */
  minutes?: number
  /** Optional. Capabilities the deck needs. Version 1 defines only "microphone" (see §7). */
  permissions?: string[]
}
```

（代码注释按仓库约定保留英文。）

### 2.2 规则

1. **定义时机**：稿件必须在窗口 `load` 事件之前定义 `window.hppt`，可以写在同步脚本里或 `DOMContentLoaded` 中。`load` 之后宿主最多等约 4 秒，仍然找不到就改用其他识别方式。
2. **确定性**：`goto(i)` 必须能从任意一步直接到任意一步，包括前进、后退和跨多步，结果画面只取决于 `i`。同一个 `i` 调用两次，画面必须相同。
3. **初始状态**：首次调用 `goto` 之前，稿件必须显示第 0 步。
4. **不得自己翻页**：稿件不得自行改变当前步骤，例如用定时器、`animationend` 或自动播放来翻页。循环背景动画和视频可以有，但不能改变当前步骤。
5. **动画**：从第 `i` 步到第 `i + 1` 步可以有过渡动画，建议不超过 800 ms。跳转和后退应当直接到位。如果 `goto` 返回 Promise，应当在过渡结束时 resolve；超过 5 秒仍未 resolve，宿主按已到位处理。
6. **断网**：稿件不得从网络加载任何东西，包括 CDN、网络字体、接口和统计脚本。宿主会拦截一切网络请求，并把被拦截的地址告诉用户。
7. **不依赖持久存储**：稿件不得依赖 `localStorage`、`IndexedDB` 或 Cookie。在宿主里它们最多只是内存里的替身。
8. **键盘**：直接在浏览器中打开时，稿件应当支持键盘翻页：→ ↓ 空格 PageDown 前进，← ↑ PageUp 后退。这些处理也必须通过 `goto` 完成。宿主从不把键盘焦点交给稿件，所以不会和宿主自己的控制冲突。
9. **视口**：稿件默认是**自适应**的：宿主把整块放映屏幕交给稿件，尺寸和宽高比都与屏幕一致，由稿件自己排版（使用 `vw`、`vh`、`%` 等相对单位，或像运行时的 `.hppt-stage` 那样自行缩放）。稿件应当在 4∶3 到 21∶9 之间的任意宽高比下都显示正常。专为某个固定画布设计的稿件，在 `<head>` 中用 `<meta name="hppt-viewport" content="width=1920, height=1080">` 声明（或在清单中写 `viewport`，见 4.2 节）；宿主随后按这个尺寸渲染，并等比缩放、四周留黑边。宽高单位为 CSS 像素，范围 320 × 240 到 7680 × 4320。
10. **备注是纯文本**：宿主把 `title` 和 `note` 当纯文本显示，从不当作 HTML 渲染。

### 2.3 版本

- 缺省 `version` 与 `version: 1` 都表示第 1 版。
- `version` 高于宿主已知的最高版本时，宿主应当仍按本文的 `steps` 与 `goto` 尝试放映，并提示用户可能需要更新播放器。
- 以后的版本只增加可选字段。真正不兼容的改动会改用新的全局名（例如 `window.hppt2`），第 1 版稿件永远可以放映。

### 2.4 宿主要求

- 把稿件放在 `<iframe sandbox="allow-scripts">` 中运行，**不加** `allow-same-origin`，并施加第 6 节的内容安全策略。
- 稿件报告的一切都不可信：检查类型、截断字符串，只按纯文本显示。
- 不把键盘焦点交给稿件，由宿主统一驱动翻页，来源包括键盘、翻页笔和遥控。
- 把整块放映屏幕交给自适应稿件。同一稿件的预览（例如演讲者视图中的预览）必须按观众屏的尺寸渲染后再缩小，避免自适应稿件在小预览里切换成另一种排版。
- 识别顺序：`window.hppt` → `window.huique`（同一对象的早期名称，为兼容而接受）→ reveal.js 等已知框架 → 滚动吸附型稿件 → 模拟按键 → 单页。

---

## 3. 参考运行时：`hppt-runtime.js`

手写一个确定的 `goto` 容易出细小错误，后退时尤其如此。参考运行时（MIT，约 150 行，零依赖）根据声明式标记生成 `window.hppt`。作者和 AI 助手应当把它原样粘贴到 `<body>` 末尾。

### 3.1 标记

```html
<div class="hppt-stage">                              <!-- optional fixed 1920x1080 canvas -->
  <section class="hppt-slide" data-title="Why now">  <!-- one slide (page) -->
    <h1>Why now</h1>
    <p class="hppt-step">Costs fell tenfold</p>       <!-- revealed at the next step -->
    <p class="hppt-step">Everyone has an assistant</p>
    <aside class="hppt-note">Pause and ask the room.</aside>  <!-- speaker notes, never shown -->
  </section>
</div>
```

- 每个 `.hppt-slide` 是一页，算一步；页内每个出现组再各多一步。
- `.hppt-step` 元素按文档顺序出现。`data-step` 值相同的元素一起出现，出现时机以其中第一个元素的位置为准。
- 一页中第一个 `.hppt-note` 作为该页第一步的备注。
- 页标题取 `data-title`；没有时取第一个 `h1`–`h3` 的文字。

### 3.2 运行时设置的类名和事件

| 名称 | 设置在 | 含义 |
|---|---|---|
| `hppt-active` | 当前的 `.hppt-slide` | 显示这一页。 |
| `hppt-shown` | 已出现的 `.hppt-step` | 显示这个元素。之前各页的步骤全部显示，之后各页的步骤全部不显示。 |
| `hppt-jump` | `<html>` | 上一次移动不是“前进一步”，应关闭过渡，让画面直接到位。 |
| `hppt:step` 事件 | `window` | `detail = { index, page, from }`。可用来驱动 Canvas、图表或 WebGL，并始终画出 `index` 对应的最终状态。 |

运行时只切换类名，所以视觉设计全部写在稿件自己的 CSS 里。

### 3.3 其他行为

- 键盘：→ ↓ PageDown 空格 Enter 前进；← ↑ PageUp Backspace 后退；Home、End 分别到第一步和最后一步。在表单输入框里打字时不响应。
- URL 中的 `#hppt=5` 会直接打开第 5 步，便于在无头浏览器里逐步截图。浏览器允许时，翻页会同步更新这个片段。
- 如果存在 `.hppt-stage`，运行时会把它等比缩放到窗口大小，居中显示，四周留黑边。

---

## 4. `.hppt` 包（`hppt/1`）

### 4.1 结构

`.hppt` 文件是一个 ZIP 压缩包，条目只能使用 Stored 或 Deflate 压缩方式。

```
talk.hppt
├── manifest.json   required; MUST be the first entry
├── index.html      required; the self-contained deck
└── cover.png       optional; 1280 × 720 preview image
```

第 1 版**只允许这三个文件名**。稿件需要的样式、脚本、图片、字体、音频和视频，都必须内联进 `index.html`，例如写成 `data:` URL。

### 4.2 `manifest.json`

```json
{
  "format": "hppt/1",
  "protocol": 1,
  "title": "Why now",
  "lang": "en",
  "aspect": "16:9",
  "entry": "index.html",
  "steps": 6,
  "pages": 3,
  "outline": ["Why now", "Two shifts", "Thank you"],
  "minutes": 12,
  "media": { "audio": false, "video": true },
  "permissions": [],
  "fonts": [{ "family": "Inter", "license": "OFL-1.1", "embedded": true, "subset": true }],
  "created": "2026-12-16T09:30:00Z",
  "generator": { "name": "hppt-skill", "version": "1.0.0" },
  "files": {
    "index.html": { "bytes": 482113, "sha256": "9f2c…" },
    "cover.png": { "bytes": 83021, "sha256": "11ab…" }
  }
}
```

| 字段 | 必需 | 说明 |
|---|---|---|
| `format` | 是 | 固定为 `hppt/1`。 |
| `protocol` | 是 | 稿件实现的 `window.hppt` 版本。 |
| `title` | 是 | 不超过 120 个字符。 |
| `entry` | 是 | 第 1 版固定为 `index.html`。 |
| `files` | 是 | 清单以外的每个文件，记录字节数和小写十六进制的 SHA-256。 |
| `lang` | 建议 | 稿件内容的 BCP 47 语言标签，例如 `en`、`zh-CN`、`ja`。 |
| `steps`、`pages`、`outline` | 建议 | 由打包工具静态统计，宿主不运行稿件也能列出它。与稿件运行时报告的不一致时，以运行时为准，宿主给出提醒。 |
| `media` | 建议 | 稿件是否含音频或视频。宿主据此把声音输出设置放到显眼位置。 |
| `permissions` | 可选 | 目前只定义了 `"microphone"`，见第 7 节。 |
| `viewport` | 可选 | 专为固定画布设计的稿件写 `{ "width": 1920, "height": 1080 }`（见 2.2 节第 9 条）。缺省表示自适应。清单中的值优先于稿件里的 `<meta name="hppt-viewport">`。 |
| `aspect`、`minutes`、`fonts`、`created`、`generator`、`author` | 可选 | `aspect` 仅供参考。`fonts` 列出内嵌字体及其许可证。 |

讲者备注**不**放进清单，只以稿件中的 `window.hppt.steps[].note` 为准。

### 4.3 上限（由宿主强制）

| 项目 | 上限 |
|---|---|
| `index.html` | 16 MiB |
| 整个 `.hppt` 文件 | 24 MiB |
| 解压后总大小 | 24 MiB，且压缩比不超过 100∶1 |
| `manifest.json` | 256 KiB |
| 条目数 | 3 |
| 步骤数 | 2000 |

### 4.4 完整性校验

1. 读取 ZIP 中央目录，检查条目名称、声明的大小和压缩方式。拒绝符号链接、绝对路径和 `..`。
2. 解析 `manifest.json`。`format` 不是 `hppt/1` 时拒绝打开，并给出明确说明。
3. 流式解压每个文件，其大小和 SHA-256 必须与 `files` 一致，否则拒绝打开，提示“文件已损坏或被修改过”。
4. 校验值只能证明包内文件彼此一致，**不能**证明是谁做的。第 1 版不涉及签名。

### 4.5 字体

- 优先使用同时覆盖拉丁文字和中日韩文字的系统字体栈，例如 `system-ui, -apple-system, "Segoe UI", "Helvetica Neue", Arial, "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif`。
- 只内嵌许可证允许再分发的字体（例如 SIL 开放字体许可证），做子集化，并在 `fonts` 中声明。
- 稿件内嵌了未声明的字体时，打包工具应当给出警告；宿主应当在稿件信息面板中显示内嵌字体及其许可证。这只是提醒，不构成法律意见。

### 4.6 兼容性

- 主版本号变化（`hppt/2`）表示旧宿主无法安全打开。旧宿主必须拒绝打开，并建议升级。
- 新增可选字段不改变版本号，解析器必须忽略未知字段。
- 宿主必须始终能打开 `hppt/1`。

### 4.7 加密包（`hppt-encrypted/1`）

稿件可以用密码保护。加密包仍是扩展名为 `.hppt` 的 ZIP 文件，但格式名不同，所以不支持加密的宿主会提示需要更新版本，而不会误读。

```
talk.hppt
├── manifest.json   required; MUST be the first entry; reveals nothing about the deck
└── payload.bin     required; the encrypted bytes of a complete hppt/1 package
```

```json
{
  "format": "hppt-encrypted/1",
  "encryption": {
    "cipher": "AES-256-GCM",
    "nonce": "<24 hex digits>",
    "kdf": { "name": "argon2id", "memory_kib": 65536, "iterations": 3, "parallelism": 1, "salt": "<32 hex digits>" }
  },
  "files": { "payload.bin": { "bytes": 123456, "sha256": "…" } }
}
```

1. 密钥为 32 字节，由 UTF-8 编码的密码经 Argon2id（版本 0x13）按给定参数和随机的 16 字节盐派生。
2. `payload.bin` 是对一个完整 `hppt/1` 包（4.1–4.4 节）做 AES-256-GCM 加密的结果：使用随机的 12 字节随机数，末尾附 16 字节认证标签，关联数据为 ASCII 字符串 `hppt-encrypted/1`。
3. 宿主必须在解密前核对 `payload.bin` 的大小和 SHA-256；必须拒绝内存超过 262144 KiB、迭代超过 10 次或并行度超过 4 的密钥派生参数；认证标签校验失败必须按密码错误处理。解密得到的包随后按普通 `hppt/1` 包完整校验，上限相同。
4. 加密包的清单中不含标题、封面、大纲或备注。宿主从不保存密码，解密后的内容只保存在内存中。
5. 每次导出都必须重新生成盐和随机数。忘记密码将无法找回。

---

## 5. 宿主可以接受的其他输入

| 输入 | 处理 |
|---|---|
| 单个 `.html` 文件 | 作为稿件检查并放映。宿主可以提供“打包为 `.hppt`”。 |
| 含 HTML 与资源的 `.zip` | 先确定入口：优先 `index.html`，否则取唯一的 `.html`，再不行就让用户选。然后把相对路径引用的资源内联成单个文档，再做检查。缺失文件、超出上限都要告诉用户。 |
| `format` 不是 `hppt/1` 的 `.hppt` | 拒绝打开，说明它不是一份 HPPT 单稿。 |

---

## 6. 沙箱策略

宿主对稿件文档施加以下内容安全策略：

```
default-src 'none';
script-src 'unsafe-inline' 'unsafe-eval' blob: data:;
style-src 'unsafe-inline' data: blob:;
img-src data: blob:; media-src data: blob:; font-src data: blob:;
connect-src data: blob:; worker-src blob: data:;
frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'
```

iframe 不加 `allow-same-origin`、`allow-popups`、`allow-top-navigation`、`allow-downloads` 或 `allow-modals`。除第 7 节所述情况外，`allow` 属性为空。

---

## 7. 媒体与麦克风

### 7.1 音频与视频

- `<audio>`、`<video>` 和 Web Audio 照常使用。**输出设备由宿主决定**，稿件不得调用 `setSinkId`，也不得枚举输出设备。
- 第 0 步显示之前不要出声。背景音乐应在某一步的 `goto` 里开始，需要时在离开该步时停止，以保证跳转结果确定。
- 宿主可以随时把稿件静音或暂停，例如黑屏时、预览窗格里、输出设备断开时。稿件无需处理这些情况。

### 7.2 麦克风

稿件使用标准接口：

```js
navigator.mediaDevices.getUserMedia({ audio: true })
  .then(function (stream) {
    var ctx = new AudioContext()
    var analyser = ctx.createAnalyser()
    ctx.createMediaStreamSource(stream).connect(analyser)
    // Visualize with analyser.getByteFrequencyData(...), or record and play back.
  })
  .catch(function () {
    // No permission or no microphone: show a static fallback. The deck must still work.
  })
```

1. **必须声明**：在清单的 `permissions` 里写 `"microphone"`；单独的 `.html` 文件写在 `window.hppt.permissions` 里。
2. **只给音频**：请求视频（摄像头）一律被拒绝。
3. **没有麦克风也要能放**：`getUserMedia` 可能以 `NotAllowedError` 拒绝，也可能返回静音音轨（体检时、预览里、麦克风被拔掉后）。稿件必须仍能完整放映。
4. **不要选择设备**：`enumerateDevices` 只返回一个虚拟设备，真正用哪个麦克风由用户在宿主里选。

### 7.3 宿主对麦克风的要求

> 桌面预览版使用宿主 WebView 采集所选输入并传给观众端。操作系统原生层采集仍是草案目标。

- 宿主在沙箱内自行实现 `getUserMedia` 和 `enumerateDevices`：在原生层采集**用户选定的麦克风**，以标准 `MediaStream` 送进沙箱。宿主不得修改操作系统的默认输入设备。
- 只有稿件声明了麦克风、并且用户在放映开始前确认，才提供真实音频。稿件调用了 `getUserMedia` 却没有声明时，宿主应当在放映前询问用户，并提示作者补上声明。
- 只有观众看到的那一份稿件拿到真实音频；预览和体检只拿到静音音轨。
- 放映结束时停止采集。

---

## 8. 最小示例（不用运行时）

三页四步。双击即可在浏览器里放映；HPPT 播放器通过 `window.hppt` 识别它。

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Minimal example</title>
<style>
  html, body { margin: 0; height: 100%; background: #000; }
  #stage { position: absolute; left: 50%; top: 50%; width: 1920px; height: 1080px;
    transform-origin: 0 0; background: #f6f3ec; color: #1b1b1b;
    font: 56px/1.4 system-ui, -apple-system, "Segoe UI", Arial, sans-serif; }
  .slide { position: absolute; inset: 0; padding: 140px 160px; box-sizing: border-box; display: none; }
  .slide.on { display: block; }
  h1 { font-size: 112px; margin: 0 0 48px; }
  .item { opacity: 0; transform: translateY(24px); transition: .4s; }
  .item.on { opacity: 1; transform: none; }
</style>
</head>
<body>
<div id="stage">
  <section class="slide"><h1>Minimal example</h1><p>Press → to continue</p></section>
  <section class="slide"><h1>Two things</h1><p class="item">The protocol is tiny</p></section>
  <section class="slide"><h1>Thank you</h1></section>
</div>
<script>
(function () {
  var slides = document.querySelectorAll('.slide')
  var item = document.querySelector('.item')
  var current = 0
  // Four steps: cover / page 2 without the item / page 2 with the item / closing page.
  var plan = [[0, false], [1, false], [1, true], [2, false]]

  function goto(i) {
    i = Math.max(0, Math.min(plan.length - 1, i))
    current = i
    slides.forEach(function (s, k) { s.classList.toggle('on', k === plan[i][0]) })
    item.classList.toggle('on', plan[i][1])
  }

  window.hppt = {
    version: 1,
    title: 'Minimal example',
    steps: [
      { title: 'Cover', note: 'Introduce yourself, 30 seconds.', page: 1 },
      { title: 'Two things', page: 2 },
      { title: 'Two things (2)', note: 'Stress "tiny".', page: 2 },
      { title: 'Thank you', page: 3 }
    ],
    goto: goto
  }

  // Keyboard navigation when opened directly in a browser.
  addEventListener('keydown', function (e) {
    var d = { ArrowRight: 1, ArrowDown: 1, ' ': 1, PageDown: 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 }[e.key]
    if (d) { e.preventDefault(); goto(current + d) }
  })

  // Scale the 1920x1080 canvas to fit the window, centered.
  function fit() {
    var k = Math.min(innerWidth / 1920, innerHeight / 1080)
    document.getElementById('stage').style.transform = 'scale(' + k + ') translate(-50%, -50%)'
  }
  addEventListener('resize', fit)
  fit()
  goto(0)
})()
</script>
</body>
</html>
```

对应的 `manifest.json`：

```json
{
  "format": "hppt/1",
  "protocol": 1,
  "title": "Minimal example",
  "lang": "en",
  "entry": "index.html",
  "steps": 4,
  "pages": 3,
  "files": { "index.html": { "bytes": 0, "sha256": "filled in by the packer" } }
}
```

使用运行时的完整示例见 `runtime/example.html`。

---

## 9. 安全考虑

- 稿件是不可信代码，安全依靠沙箱和第 6 节的策略，而不是指望稿件守规矩。
- 校验值只能发现损坏，发现不了恶意作者。宿主应当在全屏之前先显示稿件的封面和信息，并列出被拦截的网络请求。
- 宿主必须在稿件声明需求并经用户确认后，才向稿件提供麦克风音频。应限制网络与存储访问，告知用户运行第三方脚本的风险。

---

## 10. 变更记录

- 草案 1（2026-12）：首个版本。

---

## 11. 许可

本规范、参考运行时和示例代码均以 MIT 许可证发布，许可证全文见[英文版](hppt-v1.md#11-license)。版权归属见 [LICENSE](../LICENSE)。
