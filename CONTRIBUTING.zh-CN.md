[English](CONTRIBUTING.md) | 简体中文

# 参与 HPPT

## 从一次真实的演讲说起

哪一步让你在现场手忙脚乱？欢迎用中文或英文[反馈问题或建议功能](https://github.com/shuquebot/hppt-html-ppt/issues/new/choose)。请说明操作系统、屏幕排列，并提供用虚构内容制作的最小稿件。请删除演讲备注、配对链接、密码、个人路径和录音。安全问题请[私密报告](SECURITY.zh-CN.md)。

## 开始修改

1. 先搜索已有问题。涉及稿件协议、文件格式或权限的改动，请先讨论方案。
2. Fork 仓库，从 `main` 新建分支，参考[本地运行说明](README.zh-CN.md#从源码运行)。
3. 一次解决一个问题。补回归测试或[最小测试稿件](conformance/README.zh-CN.md)，运行[相关检查](docs/TESTING.zh-CN.md)。
4. 代码注释、提交信息使用英文。中英文文档同步修改，协议以英文为准。界面文案写入 `packages/ui/src/i18n/` 下的两份翻译。界面改动请参考[设计指南](docs/design/design-language.zh-CN.md)。
5. 使用 `git commit -s` 为每次提交添加签署行，确认符合[开发者来源证明 DCO](https://developercertificate.org/)。只提交你有权按项目许可分享的内容。新增依赖和素材请说明来源、版权和许可条款。原创贡献按 [MIT 许可证](LICENSE) 提交。

## 审核与合并

向 `main` 发起拉取请求，说明用户能感知的变化、已执行的测试和未能实测的硬件。涉及界面时，附上使用虚构内容的截图。代码所有者负责审核社区提交，也可能要求修改。只有一名维护者时，维护者自己的拉取请求可在自动检查通过后自行合并。请在拉取请求中讨论，待自动检查通过、讨论解决后压缩合并。外部贡献者无需仓库写权限。请遵循[社区行为准则](CODE_OF_CONDUCT.zh-CN.md)。
