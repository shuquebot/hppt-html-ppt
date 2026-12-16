[English](TESTING.md) | 简体中文

# 测试 HPPT

## 自动检查

在干净的源码副本里准备好[构建环境](../README.zh-CN.md#从源码运行)、Python 3.9 以上版本、rustfmt 和 Clippy，然后运行以下命令。Windows 上如果没有 `python3`，可使用 `py -3`。

```sh
npm ci
npm run typecheck
npm run check:docs
python3 skill/hppt/scripts/test_scripts.py
cd apps/desktop/src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

CI 在 Windows 上构建 NSIS 调试安装包，检查应用启动和二次启动交接。macOS 工作流按需运行。投影、声音和触屏手势还需要实机验收。

## 发布安装包之前

每次记录提交、系统版本、显示缩放和硬件，明确标注未测项目。只使用虚构的演示内容。单项协议行为可参考[一致性测试](../conformance/README.zh-CN.md)。

| 操作 | 预期结果 |
|---|---|
| 在干净系统安装，打开含空格和中文的路径，再双击另一份 .hppt 稿件 | 运行中的播放器接收新文件，重启后文件关联仍有效。 |
| 单屏彩排后切换到缩放不同的双屏，副屏放在主屏左侧 | 观众画面在所选屏幕上。反复放映后窗口尺寸稳定。覆盖最大化和普通窗口。 |
| 交换屏幕，拔掉投影 | 检查回退行为，确认备注没有投到大屏。 |
| 播放 HTML、ZIP 和加密包，尝试正确和错误密码 | 能加载或给出可理解的错误。切换失败时原稿件保持可见。 |
| 接耳机，试听音响，拒绝再单场允许麦克风 | 仅观众端发声，下一场重新确认权限。 |
| 在可信 Wi-Fi 配对，滑动、关闭面板、停止遥控 | 明确滑动一次只切一步。关闭面板仍可控，停止遥控后连接失效。 |
| Windows 测试安装和卸载，macOS 检查签名与公证 | 记录安装包完整性、系统提示和清理结果。 |

分发前请审阅[第三方许可](../THIRD_PARTY.zh-CN.md)，随包附上所需声明，为每个签名安装包发布校验值。CI 调试产物仅供测试。
