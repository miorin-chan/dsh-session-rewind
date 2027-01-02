# 回退实现说明

产品行为与验收标准见[产品设计](../DESIGN.md)。
本页记录当前 DSH 下的接口与实现边界。

## 接入宿主

插件仅使用 DSH 公开接口与插槽，不修改宿主源码。
执行遵循 `session/fork`、`session/create` 与 `workspace/archiveSession` 权限。

- Host 侧（`src/host/index.ts`、`src/lib/rewind-host.ts`）注入 `connection`、`attachments` 与 `sessionQuery`。
  Client 通过 `ctx.connection.fetch` 调用受鉴权的只读路由 `/api/dsh-session-rewind/prepare` 与
  `/api/dsh-session-rewind/file`，用于计算分叉边界、查询 `workspace/session-activity` 和读取普通附件。
- Client 侧的 `conversation.chat.user-actions`（`id: 'dsh-session-rewind'`）在原生操作行 `[data-clock="start"]` 的
  复制按钮左侧挂载回退按钮，`conversation.input.right` 提供附件注入入口，`shell.overlay` 挂载原生轻提示和确认弹窗。

## 判断重发去向

ACP 自主唤醒和回合内引导也可能写成 `user/message`。
消息操作入口、回退控制器及两条只读路由均排除带 `source.acpWake` 或 `source.acpSteer: true` 的消息。
其余消息的 `source.acpProfile` 只记录历史来源。

`src/lib/acp.ts` 按需读取两个可选服务，插件可独立启停。

- Host 在准备响应中返回 `acpSessions.isAcpOwned(sessionId)` 的布尔值。
  `false` 包括已由 DSH 接管的会话。
  缺少服务或准备请求失败时，Client 才用历史来源判断是否需要提示。
- 首轮新建时，Client 通过 `acpActiveSession.getHeroTarget()` 读取空白会话的当前选择。
  若服务存在但无法报告选择，也提示用户在发送前核对。
  回退不写入 ACP 选择，不复制绑定，不提交消息。
  后续分支已有历史，由 DSH 处理。

## 会话与草稿

对于第 T 轮（T > 1），在第 T − 1 轮结束及后续独立会话事件之后、第 T 轮的入队或开始事件之前调用 `fork`，
传入 `increaseTitle: false`。
首轮没有可分叉的前置事件，改为创建新会话，不调用手动重命名。
若 Host 确认仍由 ACP 托管，创建时省略 DSH 预设。
其余情况沿用记录的 `agentPreset`，预设无效时停止，不自动换成默认预设。

`sessions.using` 等到首次打开尝试结束后，仍需检查 `openState`。
分支可能暂时在列表中标为空白，触发 ACP 新建页的发送逻辑。
此时刷新列表，确认 `blank: false`，再逐项核实继承队列的删除结果。
任一步骤失败都不切换、不归档，已创建的子会话保留。

用 `whenDraftExists: 'replace'` 初始化文本草稿。
若原会话在工作区列表，先同步置顶并插到原会话正前方，再切换、归档。
仅当前回合运行或用户已确认停止所列工作时才带 `stopActivity: true`。
若首次归档因新增的非回合活动被拒，只确认归档操作。

## 附件

- 通过 `session.readAttachment` 读取已存储图片，保留 MIME 与原文件名。
- 普通文件路由校验所属会话、消息及附件索引后，用 `ctx.attachments.readFileStream` 读取原始字节，
  以 `application/octet-stream` 与原文件名构造文件。
- 切换并聚焦新会话后，将 `File[]` 按顺序注入输入框内隐藏的原生多文件控件，必要时回退到剪贴板粘贴链路。
