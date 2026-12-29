# 君子未言

[English](README.md)

点击普通用户消息下方 **复制** 左侧的 **回退**，即可回到该轮开始前。
正文和附件会放入新对话的输入框，供你编辑后手动发送。
切换后原对话归档，点击 **取消归档** 就能回到原对话。

原对话由 ACP 托管，或回退首轮后新对话可能使用 ACP 时，创建前会提示重发去向。
首轮请在发送前核对选定的智能体，选择 ACP 会开启独立的远端会话。
后续分支由 DSH 续聊，原 ACP 会话仍与原对话关联。
归档时会停止的子智能体、后台任务和定时提醒也会列在确认框中。
回退的适用范围与预期体验见[产品设计](DESIGN.md)。

在源码目录执行 `pnpm install` 完成构建后，从 **插件** > **添加插件** 选择该目录。

## 界面与入口

在「复制」旁点击「回退」。回退完成后，消息正文回到输入框，顶部轻提示提供「取消归档」入口。

**回退结果**

<picture> <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/main-dark.png"> <img
width="800" alt="回退后的对话界面，输入框恢复原草稿且顶部显示取消归档提示" src="docs/assets/screenshots/main-light.png"> </picture>

**消息操作入口**

<picture> <source media="(prefers-color-scheme: dark)" srcset="docs/assets/screenshots/entry-dark.png">
<img width="614" alt="用户消息下方与复制并列的回退按钮" src="docs/assets/screenshots/entry-light.png"> </picture>

[项目文档](docs/README.md)
