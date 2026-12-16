[English](THIRD_PARTY.md) | 简体中文

# 第三方声明

## MIT 许可范围

[LICENSE](LICENSE) 适用于 HPPT 自有的代码、文档、协议、Skill、示例和原创美术资源。应用图标和字标来自本项目，内置示例的行星与星空纹理由程序生成。应用调用系统字体，仓库不分发字体文件。复制参考运行时时请保留 MIT 声明，包括内联进 HTML 文件的情形。稿件作者保留其原创演示内容的权利。

## 依赖

发行安装包内的 `HPPT-NOTICES.txt` 包含许可原文和对应版本的源码链接。锁文件记录构建时获取的第三方代码。安装 Python 3 和 Cargo 后，可运行以下命令，列出各平台和构建工具依赖的版本、声明的许可证和源码地址。

```sh
python3 scripts/licenses.py
```

- [JavaScript 依赖](package-lock.json)包含 React（MIT）、FormatJS 和 Tauri API。开发工具链包含按 CC BY 4.0 授权的 caniuse-lite 数据。
- [Rust 依赖](apps/desktop/src-tauri/Cargo.lock)包含 Tauri、WebView 绑定和 ZIP 处理库。部分依赖有多项许可条款。以原版使用的 MPL-2.0 依赖包括 [cssparser](https://crates.io/crates/cssparser)、[cssparser-macros](https://crates.io/crates/cssparser-macros)、[selectors](https://crates.io/crates/selectors)、[dtoa-short](https://crates.io/crates/dtoa-short) 和 [option-ext](https://crates.io/crates/option-ext)。清单会给出各锁定版本的源码地址。
- 分发二进制之前，请按实际目标平台和功能复核，随包提供适用的版权声明、许可全文和 NOTICE，并按要求提供相应源码。注册表元数据只能帮助定位原文，不能替代应履行的义务。参阅 [MPL 常见问题](https://www.mozilla.org/en-US/MPL/2.0/FAQ/)。
