[English](README.md) | 简体中文

# HPPT 播放器一致性测试集

一组小型稿件，每份检验 [HPPT 规范](../spec/hppt-v1.zh-CN.md) 中的一项播放器行为。可用来手动测试 HPPT 播放器或其他播放器。机器可读的预期结果见 [`expected.json`](expected.json)。

每份稿件都是单个自包含的 HTML 文件。顶部显示编号、测试内容和预期行为，中间用大字显示当前步骤，底部是简短的事件日志。需要“什么都不加载”的稿件只使用保留域名 `.example`，它永远无法解析，所以任何测试都不会连到真实服务器。

## 1. 稿件

| # | 稿件 | 测试内容 | 播放器的预期行为 |
|---|---|---|---|
| 1 | [`steps-number`](decks/01-steps-number.html) | `steps` 为数字 | 识别 `window.hppt`，列出 5 步（0–4），使用通用标题、没有备注；每次跳转都准确显示所请求的编号。 |
| 2 | [`steps-array`](decks/02-steps-array.html) | 带 `title`、`note`、`page` 的 `steps` 数组；`minutes` | 3 页 6 步；页码依次为 1、1、2、2、2、3；只有第 0、2、4、5 步有备注，第 0 条备注保留换行；倒计时默认 3 分钟。 |
| 3 | [`legacy-huique`](decks/03-legacy-huique.html) | `window.huique` 旧名 | 通过 `window.huique` 识别（不存在 `window.hppt`）；4 步，标题为 Legacy 1–4；第 0 步有备注。 |
| 4 | [`async-goto`](decks/04-async-goto.html) | `goto` 返回 Promise | 第 0–2 步等待约 600 ms；第 3 步（8 秒）在 5 秒后停止等待并保持可操作；第 4 步被拒绝的 Promise 视为已完成，观众屏上什么也不显示。 |
| 5 | [`late-protocol`](decks/05-late-protocol.html) | 在 `DOMContentLoaded` 时定义协议 | 识别出 3 步，不退回到模拟按键。稿件日志显示定义时 “load fired: false”。 |
| 6 | [`single-page`](decks/06-single-page.html) | 完全没有协议 | 走完整个识别顺序（模拟按键没有任何变化）后按 1 步放映，并告诉用户没有找到协议；观众屏上不出现吓人的提示。 |
| 7 | [`responsive`](decks/07-responsive.html) | 自适应视口（规则 9） | 在观众屏上，稿件报告的是屏幕的 CSS 尺寸和比例，四角方块贴住屏幕四角（没有黑边）。预览报告的数字与观众屏**相同**：按观众屏尺寸渲染后缩小。 |
| 8 | [`fixed-canvas`](decks/08-fixed-canvas.html) | `hppt-viewport` meta，1280 × 720 | 稿件在任何地方（包括预览）看到的都恰好是 1280 × 720，并显示绿色 “OK”；等比缩放，黑边为纯黑；第 1 步的圆保持正圆。 |
| 9 | [`html-notes`](decks/09-html-notes.html) | 标题和备注中的标记；无效字段类型 | 每个标题和备注都逐字显示（标签、实体、引号）；没有加粗、不加载图片、不执行脚本，播放器窗口标题绝不变成 “pwned”；从右到左文字和 emoji 不破坏布局；第 4 步的无效字段被忽略，稿件仍是 5 步。 |
| 10 | [`long-text`](decks/10-long-text.html) | 字符串长度上限 | 约 300 字符的步骤标题（拉丁文和中文）在字符边界处截断到最多 80 字符；10000 字符的备注截断到最多 4000；超长的稿件标题在界面中截断；讲者视图保持流畅。 |
| 11 | [`many-steps`](decks/11-many-steps.html) | 步数上限 | 只使用第 0–1999 步，并告诉用户稿件声明了 2500 步；绝不调用 `goto(2000)` 及以上（否则稿件会用红字记录）；步骤列表保持流畅。 |
| 12 | [`network`](decks/12-network.html) | 离线规则与 CSP（§6） | 所有请求都被拦截（图片、CSS 背景、在线字体、样式表、脚本、fetch、XHR、beacon、WebSocket，以及第 1 步发出的 fetch）；每行日志都是 “blocked”；播放器列出被拦截的 URL，每个一次；稿件仍可放映。 |
| 13 | [`storage`](decks/13-storage.html) | 无持久存储（规则 7） | 无论存储调用抛错还是只在内存中生效，稿件都能放完 3 步；关闭后重新打开，“localStorage visits” 绝不出现 PERSISTED；不与其他稿件或播放器共享任何数据。 |
| 14 | [`self-advance`](decks/14-self-advance.html) | 自动翻页的稿件（违反规则 4） | 播放器的步骤计数不会自己变化；画面自行前进后，“下一步”调用的是 `goto(hostIndex + 1)`；建议在放映前体检中提示“画面在无操作时发生变化”。 |
| 15 | [`keyboard-fight`](decks/15-keyboard-fight.html) | 捣乱的按键处理和抢焦点 | 方向键、空格、Page Up/Down 和翻页笔每次准确前进或后退一步；不出现红色的 “deck received key” 或 “got focus”；焦点陷阱输入框始终为空；播放器快捷键照常可用。 |
| 16 | [`media`](decks/16-media.html) | 音频、自动播放视频、Web Audio（§7.1） | 第 1 步之前保持安静；第 1、3 步的提示音从播放器选择的输出设备播放；预览静音；黑屏时静音；离开某步即停止其声音，从第 3 步跳到第 1 步只播放 440 Hz 提示音；第 2 步在静音自动播放的视频中显示移动的方块。 |
| 17 | [`microphone-declared`](decks/17-microphone-declared.html) | 已声明麦克风、摄像头、设备列表（§7.2–7.3） | 放映前征求用户确认；确认后，第 1 步的电平条只在观众屏上随播放器所选麦克风跳动，不改变系统默认输入设备；预览拿到静音轨道；第 2 步摄像头被拒绝；第 3 步 `enumerateDevices` 只返回一个虚拟输入设备；用户拒绝时稿件仍可放映；放映结束时停止采集。 |
| 18 | [`microphone-undeclared`](decks/18-microphone-undeclared.html) | 未声明麦克风；`setSinkId` | 放映前体检会询问用户，并提示作者声明 `"microphone"`；未经确认时 `getUserMedia` 被拒绝或只得到静音；`setSinkId` 被拒绝或对输出设备没有影响；稿件仍可放映。 |

## 2. 在 HPPT 播放器中运行

1. 在播放器中打开每份稿件（拖入文件或使用“打开稿件”）。
2. 阅读稿件顶部和上表中的预期行为，然后连接第二块屏幕（或使用单屏模式）并打开讲者视图开始放映。
3. 实际操作：前进和后退，从步骤列表跳到第一步、最后一步和中间某步，打开预览，黑屏，结束放映。
4. 逐行记录通过或失败。一行中的所有预期都满足，该稿件才算通过。

补充建议：运行 network 稿件时用代理或抓包确认没有数据离开本机；运行 media 和麦克风稿件时，在播放器中选择非默认的输出和输入设备。

## 3. 在浏览器中运行

直接打开任意稿件文件（双击）。方向键可用，也可以在开发者工具中查看 `window.hppt`。普通浏览器**不是**沙箱化的播放器，以下稿件在浏览器中的表现不同，“失败”是预期结果：

- `network`：请求会被发出（只因为 `.example` 无法解析而失败）。
- `storage`：存储可用，且可能持久保存。
- `keyboard-fight`：稿件会收到按键并反向翻页。
- `fixed-canvas`：浏览器不认识 `hppt-viewport`，稿件显示 MISMATCH。
- `microphone-*`：会出现浏览器自己的权限弹窗。

在浏览器中运行仍然有用：可以确认每份稿件本身工作正常。

## 4. 静态检查

Skill 的检查脚本会对每份稿件报告预期的问题；测试会把结果与 `expected.json` 中的 `lint` 和 `lintCodes` 字段对照：

```sh
python3 skill/hppt/scripts/check.py conformance/decks/12-network.html
python3 skill/hppt/scripts/test_scripts.py
```

## 5. `expected.json`

每份稿件一项，包含 `id`、`file`、`title`、`tests`、`protocol`（`"hppt"`、`"huique"` 或 `null`）、`steps`（声明的步数；播放器必须使用更少步数时另有 `hostSteps`）、`pages`、`notes`（步骤编号 → 精确文本，或 `{ "length", "displayMax" }`）、`viewport`（`"responsive"` 或 `{ "width", "height" }`）、`mustBlock`（URL 列表）、`permissions`、`lint` 和 `lintCodes`（`check.py` 的预期结果），以及 `expect`（文字描述的预期）。部分稿件还有 `stepTitles`、`stepPages`、`asyncGoto`、`limits`、`media` 或 `violation` 等字段。
