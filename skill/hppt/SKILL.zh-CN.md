[English](SKILL.md) | 简体中文

> 本文是 `SKILL.md` 的中文译本，供阅读参考。AI 助手加载的是英文版 `SKILL.md`。

# HPPT 演示稿

默认交付**可编辑的离线工程和可导入的 ZIP**。图片、音视频分别存放。稿件通过随附的参考运行时实现 HPPT 翻页协议（`window.hppt`），因此既能在浏览器里放映，也能在 HPPT 播放器中使用步骤、讲者备注和讲者视图。

本 Skill 中的文件（路径相对于本文件）：

| 路径 | 用途 |
|---|---|
| `assets/template.html` | 自适应起始稿件，已内联运行时。每份稿件都从它开始。 |
| `assets/hppt-runtime.js` | 参考运行时，原样内联。 |
| `scripts/check.py` | 静态自检。Python 3.9+，只用标准库。 |
| `scripts/pack.py` | 仅用于旧版 `hppt/1` 导出，会内嵌素材。工程交付跳过此脚本。 |
| `references/protocol.md` | 协议、标记、媒体与麦克风规则。超出模板范围时阅读。 |
| `references/design.md` | 视觉规则、版式与“不要做”清单。设计前阅读。 |
| `references/checklist.md` | 交付前的检查清单。 |

## 交付物

按下列结构交付，省略未用到的文件和目录。文件名简短且能说明用途。

```text
talk/
├── index.html
├── css/theme.css
├── js/scenes.js
├── assets/images/cover.webp
├── assets/video/demo.mp4
├── assets/audio/intro.mp3
└── README.md
```

HTML 放页面、备注和运行时入口，CSS 管理样式，JS 管理场景逻辑。README 写明预览、编辑、素材来源和打包方法。交付时说明页数、步数、时长、字体及未验证项。

**禁止把媒体转成 Base64 或 data URL 写入 HTML、CSS、JS、JSON。** 只有用户明确要求单文件 HTML 时才额外导出，同时保留独立素材工程。无法传附件时，按路径分别提供文本文件内容和素材清单。

稿件语言跟随用户的材料，而不是本 Skill 的语言。

## 流程

按顺序执行，不要跳过自检。

### 1. 收集内容

只问缺少的信息，一次问完：观众是谁、讲多久、希望观众记住哪一句话。使用用户自己的材料和事实，绝不编造数字、引语或出处；内容缺失时明确标为占位。

### 2. 大纲

每页一行：`标题 — 观众从这一页得到什么`，并标出哪些页要逐条出现。大约每分钟一页。先给用户看大纲并等待确认，除非用户要求直接出稿。

### 3. 设计

阅读 `references/design.md`。按内容和观众选一个方向（模板默认的克制风格是不错的起点）、一个强调色，以及适合会场的深色或浅色主题。用一句话告诉用户你的选择和理由。

### 4. 制作

将 `assets/template.html` 复制为 `talk/index.html` 并替换内容。规则：

- 每页一个 `<section class="hppt-slide" data-title="...">`。逐条出现的元素加 `class="hppt-step"`；`data-step="x"` 相同的元素一起出现。
- 每页写 `<aside class="hppt-note">`：要说的关键句、停顿和交接。备注是纯文本。
- 文件末尾内联的运行时保持原样，绝不修改；运行时够用时不要自己写 `goto`。
- 复杂画面（canvas、图表、WebGL）监听 `hppt:step` 事件，按 `detail.index` 画出该步的**最终**状态，这样跳页和后退才正确。
- 使用静态相对路径。HTML 中写 `<img src="assets/images/cover.webp" alt="封面">` 和 `<video src="assets/video/demo.mp4" poster="assets/images/cover.webp" playsinline preload="none"></video>`。`css/theme.css` 中写 `url("../assets/images/cover.webp")`。同一素材只存一份。简单矢量图可直接写 SVG 标记。
- 样式用 `<link rel="stylesheet" href="css/theme.css">` 引入。使用本地普通脚本，先加载 `js/scenes.js` 注册事件，再加载运行时，确保能接收到首步事件。纹理取自已声明的图片元素。避免动态拼接路径、联网依赖、fetch 和需要服务器的模块导入。
- 取消过期定时器和帧回调。离开 WebGL 场景时停绘，复用或释放资源。自定义动画可通过 `window.hppt.replay()` 重播当前步骤，保持索引不变。
- 所有元素用基于视口的相对单位（模板中的 `--u`），让稿件铺满任何屏幕。

### 5. 自检

在 Skill 目录下，将**工程目录**传给检查器。传入单个 HTML 文件会按单文件规则检查。

```sh
python3 scripts/check.py /path/to/talk/
```

修复错误，检查警告。以 16:9、4:3 和 21:9 逐步打开 `index.html#hppt=N`，对照 `references/checklist.zh-CN.md` 检查并说明未验证项。

### 6. 交付工程 ZIP

将整理好的目录内容打成 ZIP，确保 `index.html` 位于包根目录。排除密钥、缓存和未使用的原稿。在工程目录内可执行下列命令，省略未使用的路径。

```sh
python3 -m zipfile -c ../talk.zip index.html css js assets README.md
```

解压到新目录，断网试播。用 HPPT 0.2.0+ 导入 ZIP，需要时另存为普通 `.hppt`，受支持的独立媒体会写入 `hppt/2`。禁止直接修改 ZIP 后缀。没有安装播放器时交付 ZIP 并说明未验证项。

只有明确要求旧版 `hppt/1` 时才用 `python3 scripts/pack.py talk.html`，它会内嵌媒体。加密导出也需要内嵌媒体。

## 硬性规则（来自 HPPT 规范）

1. **离线。** 不用 CDN、在线字体、接口、统计、iframe 或远程图片。播放器会屏蔽网络。
2. **协议。** 在 `load` 事件之前定义 `window.hppt`（运行时会做）。首次调用 `goto` 之前显示第 0 步。
3. **`goto` 确定。** 任意一步都能到达任意一步（前进、后退、跳转），画面只取决于步骤编号。
4. **不自动翻页。** 不要用定时器、`animationend` 或媒体 `ended` 改变步骤。不改变步骤的循环背景动效可以保留。
5. **步骤与备注。** 1 到 2000 步。标题最多 80 字符，备注最多 4000 字符，都是纯文本。
6. **默认自适应。** 用相对单位让稿件铺满 4:3 到 21:9 的任何屏幕。只有用户明确要求时才用固定画布：加 `<meta name="hppt-viewport" content="width=1920, height=1080">`，并把各页包进 `<div class="hppt-stage">`（运行时会缩放 1920 × 1080 的舞台）。
7. **字体。** 使用带中日韩回退的系统字体栈。只有许可证允许再分发的字体（如 SIL 开放字体许可证）才能内嵌：子集化、以 `data:` URL 内联，并在打包时声明。绝不内嵌商用字体或平台专属字体。
8. **大小。** 合并样式和脚本后的 HTML 最多 16 MiB，独立媒体不计入。`hppt/1` 包上限是 24 MiB。
9. **无持久存储。** 不依赖 `localStorage`、IndexedDB 或 Cookie。
10. **媒体。** 照常使用 `<audio>`、`<video>` 和 Web Audio，但第 0 步显示之前不要出声；在需要声音的那一步的 `goto` 中开始和停止播放。绝不调用 `setSinkId` 或选择设备，设备由播放器决定。
11. **麦克风。** 只有在协议对象中写了 `permissions: ['microphone']` 时才使用（见 `references/protocol.md`），只要音频、绝不要摄像头，并且在被拒绝时稿件仍然可用。

## 视觉质量标准

- 高级而克制：一页一个观点，一个强调色，留白充足，线条少，不为装饰而装饰。
- 字体层级鲜明：大标题直接写结论，辅助文字简短，每页最多三个层级。
- 会场后排也看得清：正文至少约为屏幕宽度的 2%；每页正文不超过六行。
- 适应明亮和昏暗的会场以及较弱的投影仪：对比度高（至少 WCAG AA），不用灰底浅灰细字，不只靠颜色传达含义。
- 照顾中日韩文字：系统字体栈包含 PingFang SC、Hiragino Sans、Microsoft YaHei 和 Noto Sans CJK；中日韩文字绝不收紧字距。
- 动效安静：淡入和短距离移动，600 ms 以内，每页只用一种进入方式，并遵守 `prefers-reduced-motion`。
- 原创：绝不模仿任何公司的品牌、标志、产品界面或商标化外观，即使用户要求“做得像某某”；改为提供同样气质的中性设计。

## 改造已有稿件

用户拿来一份需要在 HPPT 播放器中放映的 HTML 稿件时，保留原有设计和内容。在副本中无损提取内嵌媒体，按真实格式命名、去重并更新 HTML、CSS 和 JS 中的引用，列出缺失素材。复用原有渲染逻辑，修复导航并补充备注，最后自检并打包工程。

## 常见错误

- 用 `setInterval` 自动翻页 → 删除；只有 `goto` 能改变步骤。
- 后退后元素仍然可见 → 用 CSS 配合运行时的 `hppt-shown` 类，不要在自己的脚本里累加状态。
- 引用 Google Fonts 或 CDN → 换成系统字体栈或内嵌的 OFL 子集。
- 没人要求却做成固定 1920 × 1080 → 改用相对单位。
- 文字用 `px` 定尺寸 → 在 4K 屏上很小、在小屏上溢出；改用 `--u` 比例。
