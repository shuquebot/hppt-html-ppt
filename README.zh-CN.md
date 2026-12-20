[English](README.md) | 简体中文

# HPPT · 离线 HTML PPT 播放器

HPPT 是一款适用于 **macOS 和 Windows** 的开源 HTML 演示播放器。一份 HTML 文件可以包含可旋转的 3D 模型、动态图表和逐步揭示的内容。观众看演示，演讲者看备注、下一步和计时器。键盘、翻页笔和同一局域网里的手机都能控制放映。

**官网 · [www.hppt.dev](https://www.hppt.dev)** · [制作演示稿的 Skill](skill/hppt/SKILL.zh-CN.md) · [稿件协议](spec/hppt-v1.zh-CN.md) · [反馈问题](https://github.com/shuquebot/hppt-html-ppt/issues/new/choose) · [MIT 许可](LICENSE)

[![下载 macOS 通用版](docs/images/download-macos.svg)](https://github.com/shuquebot/hppt-html-ppt/releases/latest/download/HPPT-macOS-Universal.dmg) [![下载 Windows x64 版](docs/images/download-windows.svg)](https://github.com/shuquebot/hppt-html-ppt/releases/latest/download/HPPT-Windows-x64-Setup.exe)

Mac 版已签名并通过 Apple 公证，支持 Apple 芯片和 Intel。Windows 版暂未签名，系统可能显示「未知发布者」。安装前请[核对 SHA-256](https://github.com/shuquebot/hppt-html-ppt/releases/latest)。

![HPPT 彩排控台，左侧是可旋转的星球，右侧是下一步和演讲备注，底部是步骤缩略图](docs/images/presenter-zh-CN.jpg)

## 为什么做 HPPT

浏览器能把一颗星球搬上大屏。可到了演讲现场，谁来管第二块屏幕？备注放哪儿？动画放到一半按翻页笔，应该继续动画，还是跳到下一页？用 AI 做演示稿时，每份文件的操作方式还可能各不相同。

我们希望演讲者把一个文件带到会场，接上投影就能讲，无需登录或上传稿件。HPPT 让播放器和稿件作者对「下一步」有共同的约定。我们把播放器、协议、参考运行时和测试稿件一起开源，方便大家制作兼容的演示稿、开发自己的播放器，也能一起改进这套约定。

## 快速体验

**用浏览器体验**　将[单文件示例](https://raw.githubusercontent.com/shuquebot/hppt-html-ppt/main/skill/hppt/assets/template.html)另存为 HTML 文件，在本地打开，按左右方向键切换步骤。也可以[下载源码 ZIP](https://github.com/shuquebot/hppt-html-ppt/archive/refs/heads/main.zip)，解压后直接打开 `runtime/example.html`，保留同目录下的脚本。

**用桌面播放器体验**　安装 HPPT 或[从源码运行](#从源码运行)后，点击「体验 3D 示例」。拖动星球、切换光照，再点缩略图回到任意一步。接入第二块屏幕后，先选观众屏再放映。单屏放映时按 **X** 可进入彩排。

| 演讲时想做的事 | 操作 |
|---|---|
| 前进一步，包括页内动画 | → 或空格 |
| 返回上一步 | ←。支持重播的稿件会重播入场动画，快速连翻时跳过。 |
| 重播当前步骤 | 按 R，或点击控台的重播按钮 |
| 观众屏的视频被拦截 | 默认自动重试。若出现提示，在控台按空格或点击「播放视频」，也可用已配对的手机点播放。 |
| 改善高分屏上的 3D 流畅度 | 放映前在「高级设置」打开「3D 流畅优先」，降低兼容画布的渲染分辨率。 |
| 缩放放映画面 | 按 + 或 −，也可以用控台的加减按钮。点击百分比恢复到 100%。固定画布放大后可拖动查看。 |
| 跳到指定步骤 | 输入步骤编号后按回车 |
| 切换下一位嘉宾的稿件 | 按 S，选择并确认稿件 |
| 暂时遮住观众屏 | B 黑屏，W 白屏 |
| 用手机控制 | 打开「手机遥控」，扫码后输入四位配对码 |
| 结束放映 | 关闭已打开的面板后按 Esc |

手机遥控是可选功能。请在可信的局域网使用，备注和控制指令通过本地 HTTP 和 WebSocket 传输。关闭面板后手机仍然连接，点击「停止遥控」即可断开。详见[安全与隐私](SECURITY.zh-CN.md)。

## 微调内容与打包

在稿件库右键点击稿件，选择「微调内容」。点预览中的文字即可修改，也能替换图片、视频和音频，在「背景与音乐」里设置单页或整份稿件。支持撤销、重做、保存和另存为。脚本动态绘制的文字、画布和 3D 场景仍需修改源代码。

首次保存 HTML 或 ZIP 会生成一个 `.hppt` 文件，保留原稿。图片和音视频可以单独放在包内，分享时只需发送这一个文件。含独立素材的 [hppt/2 包](spec/hppt-v2.zh-CN.md) 需要 HPPT 0.2.0 或更新版本。加密导出仍使用旧格式，内嵌素材后的网页上限为 16 MiB。

## 制作 HTML 演示稿

从「Skill 帮助」复制制作要求发给 AI 助手，也可以直接使用 [HPPT Skill](skill/hppt/SKILL.zh-CN.md) 和 [HTML 模板](skill/hppt/assets/template.html)。以 `index.html` 为入口，样式和脚本分别放在 `css/` 与 `js/`，图片和音视频独立存放在 `assets/` 下，通过静态相对路径引用。打包工程内容为 ZIP 后用 HPPT 打开。播放器会尝试识别已有 HTML 稿件。为了让跳转和回退都能准确还原动画状态，建议通过 [window.hppt 协议](spec/hppt-v1.zh-CN.md) 声明步骤并实现 `goto(index)`。

使用 Python 3.9 或更新版本检查工程目录。旧版 `pack.py` 会把素材转为 Base64，仅适合明确需要 `hppt/1` 的场景。

```sh
python3 skill/hppt/scripts/check.py talk/
```

播放器支持 HTML、符合要求的 ZIP 文件夹，以及普通或加密的 `.hppt` 包。暂不直接支持 PowerPoint 的 `.ppt` 和 `.pptx` 文件。放映无需接入大模型。

## 从源码运行

准备 Node.js 22.12 以上的受支持 LTS 版本、稳定版 Rust 和 [Tauri 2 构建环境](https://v2.tauri.app/start/prerequisites/)。Windows 需要 MSVC C++ 构建工具和 WebView2，macOS 需要 Xcode 命令行工具。

```sh
git clone https://github.com/shuquebot/hppt-html-ppt.git
cd hppt-html-ppt
npm ci
npm run dev
```

执行 `npm run build` 可在本机构建应用。CI 调试包仅供测试。欢迎反馈 Windows 混合缩放、多屏投影与音频设备的实机表现，详见[平台验收清单](docs/TESTING.zh-CN.md)。

## 参与项目

可以先去[讨论区](https://github.com/shuquebot/hppt-html-ppt/discussions)提问，带上最小示例[反馈问题或提需求](https://github.com/shuquebot/hppt-html-ppt/issues/new/choose)，也欢迎[提交代码](CONTRIBUTING.zh-CN.md)。播放器作者可以使用 [18 份一致性测试稿件](conformance/README.zh-CN.md)。v1 协议仍是草案。安全问题请走[私密报告渠道](SECURITY.zh-CN.md)。

## 许可证

HPPT 代码、参考运行时、原创示例和规范采用 [MIT 许可证](LICENSE)。依赖分别遵循各自的许可条款，详见[第三方声明](THIRD_PARTY.zh-CN.md)。
